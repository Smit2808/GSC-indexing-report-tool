import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import fs from 'fs/promises';
import path from 'path';
import axios, { AxiosResponse } from 'axios';
import xml2js from 'xml2js';
import readline from 'readline';
import csvParser from 'csv-parser';
import * as fsSync from 'fs';

// Define interfaces with more precise typing
interface SitemapUrlEntry {
  loc?: string;
}

interface InspectionProgress {
  lastProcessedIndex: number;
  totalUrls: number;
  processedUrls: string[];
  lastRunDate: string;
}

// Updated interface to handle nullable fields more explicitly
interface IndexInspectionResult {
  url: string;
  indexStatus: string | null;
  reasons: string | null;
  error?: string;
}

export class GoogleSearchConsoleInspector {
  private auth!: OAuth2Client;
  private searchConsole;
  private progressFilePath: string;
  private credentialsPath: string;
  private tokenPath: string;

  constructor() {
    this.searchConsole = google.searchconsole('v1');
    this.progressFilePath = path.resolve(__dirname, '../data/gsc_inspection_progress.json');
    this.credentialsPath = path.resolve(__dirname, '../config/credentials.json');
    this.tokenPath = path.resolve(__dirname, '../config/token.json');
  }

  /**
   * Authenticate with Google Search Console
   */
  async authenticate(): Promise<void> {
    const credentialsContent = await fs.readFile(this.credentialsPath, 'utf8');
    const credentials = JSON.parse(credentialsContent);

    const { client_id, client_secret, redirect_uris } = credentials.installed;
    const oAuth2Client = new OAuth2Client(
      client_id, 
      client_secret, 
      redirect_uris[0]
    );

    try {
      const token = await fs.readFile(this.tokenPath, 'utf8');
      oAuth2Client.setCredentials(JSON.parse(token));
      this.auth = oAuth2Client;
    } catch {
      await this.generateNewToken(oAuth2Client);
    }
  }

  /**
   * Generate a new OAuth token
   */
  private async generateNewToken(oAuth2Client: OAuth2Client): Promise<void> {
    const scopes = [
      'https://www.googleapis.com/auth/webmasters',
      'https://www.googleapis.com/auth/webmasters.readonly'
    ];

    const authUrl = oAuth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: scopes
    });

    console.log('Authorize this app by visiting this URL:');
    console.log(authUrl);

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    const code = await new Promise<string>((resolve) => {
      rl.question('Enter the code from that page here: ', (inputCode) => {
        rl.close();
        resolve(inputCode);
      });
    });

    const { tokens } = await oAuth2Client.getToken(code);
    oAuth2Client.setCredentials(tokens);

    await fs.writeFile(
      this.tokenPath, 
      JSON.stringify(tokens)
    );

    this.auth = oAuth2Client;
  }

  /**
   * Read URLs from CSV files in input-sheet directory
   */
  async readUrlsFromInputSheets(): Promise<string[]> {
    const inputSheetDir = path.resolve(__dirname, '../input-sheet');
    
    // Ensure input-sheet directory exists
    if (!fsSync.existsSync(inputSheetDir)) {
      fsSync.mkdirSync(inputSheetDir, { recursive: true });
      console.log(`Created input-sheet directory: ${inputSheetDir}`);
      return [];
    }

    const urls: string[] = [];

    // Read all CSV files in the directory
    const files = await fs.readdir(inputSheetDir);
    const csvFiles = files.filter(file => path.extname(file).toLowerCase() === '.csv');

    console.log(`Found ${csvFiles.length} CSV files in input-sheet directory`);

    for (const file of csvFiles) {
      const filePath = path.join(inputSheetDir, file);
      
      await new Promise<void>((resolve, reject) => {
        fsSync.createReadStream(filePath)
          .pipe(csvParser())
          .on('data', (row) => {
            // Try multiple common column names for URL
            const url = row.url || row.URL || row.link || row.href;
            if (url && !urls.includes(url)) {
              urls.push(url);
            }
          })
          .on('end', () => {
            console.log(`Processed URLs from ${file}`);
            resolve();
          })
          .on('error', reject);
      });
    }

    console.log(`Total unique URLs found: ${urls.length}`);
    return urls;
  }

  /**
   * Inspect URLs from input sheets
   */
  async inspectInputSheetUrls(
    siteUrl: string, 
    dailyLimit: number = 2000
  ): Promise<IndexInspectionResult[]> {
    // Ensure authentication
    if (!this.auth) {
      await this.authenticate();
    }

    // Read URLs from input sheets
    const allUrls = await this.readUrlsFromInputSheets();
    
    // Slice URLs based on daily limit
    const urlsToProcess = allUrls.slice(0, dailyLimit);

    console.log(`Processing ${urlsToProcess.length} URLs`);

    // Process URLs in batches
    const results: IndexInspectionResult[] = [];
    const batchSize = 10;
    
    for (let i = 0; i < urlsToProcess.length; i += batchSize) {
      const batch = urlsToProcess.slice(i, i + batchSize);
      
      const batchResults: IndexInspectionResult[] = await Promise.all(
        batch.map(async (url: string): Promise<IndexInspectionResult> => {
          try {
            const response = await this.searchConsole.urlInspection.index.inspect({
              auth: this.auth,
              requestBody: {
                inspectionUrl: url,
                siteUrl: siteUrl,
                languageCode: 'en-US'
              }
            });

            return {
              url,
              indexStatus: response.data.inspectionResult?.indexStatusResult?.verdict ?? null,
              reasons: response.data.inspectionResult?.indexStatusResult?.coverageState ?? null
            };
          } catch (error: unknown) {
            return {
              url,
              indexStatus: null,
              reasons: null,
              error: error instanceof Error ? error.message : 'Unknown error'
            };
          }
        })
      );

      results.push(...batchResults);

      // Add a delay between batches
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // Export results
    await this.exportIndexingReport(results);

    return results;
  }

  /**
   * Export indexing report
   */
  async exportIndexingReport(results: IndexInspectionResult[]) {
    const csvContent = [
      'URL,Index Status,Reasons,Error',
      ...results.map(result => 
        `"${result.url}","${result.indexStatus || 'N/A'}","${result.reasons || 'N/A'}","${result.error || 'N/A'}"`)
    ].join('\n');

    const outputPath = path.resolve(
      __dirname, 
      `../data/indexing_report_${new Date().toISOString().split('T')[0]}.csv`
    );

    await fs.writeFile(outputPath, csvContent);
    console.log(`Indexing report exported to ${outputPath}`);
  }
}