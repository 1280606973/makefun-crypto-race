// Sandbox entrypoint for predicted-crypto-race-01 (Node 22, stdlib only).
// The live bot in node/bot.mjs trades on the entrant's own machine; this
// offline sandbox program only hands PREDICTED.json to the grader.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to output');
