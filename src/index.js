import 'dotenv/config';
import { runVideos } from './jobs/videoBatch.js';
try {
  const report = await runVideos();
  if (Object.values(report.results).some(r => !r.success)) process.exitCode = 1;
} catch (error) {
  // Only explicitly safe configuration diagnostics; never print remote responses or credentials.
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('Backfill target ') || message === 'Invalid backfill mode') console.error(message);
  console.error('Video batch failed; inspect work/videos/report.json and configuration');
  process.exitCode = 1;
}
