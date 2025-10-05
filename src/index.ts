import dotenv from 'dotenv';
import path from 'path';
import { GoogleSearchConsoleInspector } from './gsc-inspector';

dotenv.config();

async function runInspection() {
  const inspector = new GoogleSearchConsoleInspector();
  
  const siteUrl = process.env.SITE_URL || 'https://example.com/';
  const dailyLimit = parseInt(process.env.DAILY_URL_LIMIT || '2000', 10);

  try {
    // Authenticate first
    await inspector.authenticate();

    // Inspect URLs from input sheets
    const results = await inspector.inspectInputSheetUrls(
      siteUrl, 
      dailyLimit
    );

    console.log(`Processed ${results.length} URLs`);
  } catch (error) {
    console.error('Error in runInspection:', error);
  }
}

runInspection().catch(console.error);