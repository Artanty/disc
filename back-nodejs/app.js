// entry for the pipeline's systemd unit (`node app.js`) — real code lives in dist/
import { main } from './dist/src/app.js';

main().catch((err) => {
  console.error('[disc] failed to start:', err);
  process.exit(1);
});
