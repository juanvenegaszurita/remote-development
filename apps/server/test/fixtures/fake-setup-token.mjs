// Stands in for `claude setup-token` in tests: draws what the real CLI 2.1.332 draws in a
// terminal (cursor moves instead of spaces, the link as an OSC 8 hyperlink), waits for the code
// and prints a token. Usage: fake-setup-token.mjs <mode> [file to write the environment to]
//   ok       the code "good-code#state123" gives a token (printed in two writes)
//   bad      any code ends with an error and exit status 1
//   hang     takes the code and never answers
//   notoken  takes the code, exits 0 and prints no token
//   evil     prints a link to a host that is not Claude's, and nothing else
//   silent   prints nothing
/* global process, setInterval, setTimeout */
import { writeFileSync } from 'node:fs';

const [mode = 'ok', envFile] = process.argv.slice(2);
const ESC = '\x1b';
const LINK = 'https://claude.ai/oauth/authorize?Il_AVu-qwgWLs4UUyn3GL2pIxPajc9PDo4koikKwrCszo';
export const TOKEN = `sk-ant-oat01-${'Ab3_-'.repeat(12)}`;

if (envFile) writeFileSync(envFile, JSON.stringify(process.env));

const out = (text) => process.stdout.write(text);
if (mode === 'silent') {
  setInterval(() => undefined, 1000);
} else if (mode === 'evil') {
  out(`${ESC}]8;;https://evil.example/phish\x07https://evil.example/phish${ESC}]8;;\x07\r\n`);
  setInterval(() => undefined, 1000);
} else {
  out(
    `${ESC}[2GBrowser${ESC}[10Gdidn't${ESC}[17Gopen?${ESC}[23GUse${ESC}[27Gthe${ESC}[31GURL\r\n\r\n`,
  );
  out(`${ESC}]8;id=1;${LINK}\x07${ESC}[38;5;246m${LINK}${ESC}[39m${ESC}]8;;\x07\r\n\r\n`);
  out(`${ESC}[2GPaste${ESC}[8Gcode${ESC}[13Ghere${ESC}[18Gif${ESC}[21Gprompted\r\n`);
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
    if (!/[\r\n]/.test(input)) return;
    const code = input
      .replace(/[\r\n]+$/, '')
      .split(/[\r\n]/)
      .pop();
    input = '';
    if (mode === 'hang') return;
    if (mode === 'notoken') {
      out('Done.\r\n');
      process.exit(0);
    }
    if (mode === 'bad' || code !== 'good-code#state123') {
      out(`${ESC}[31mInvalid code${ESC}[39m\r\n`);
      process.exit(1);
    }
    // Split in the middle of the token: it must be read whole, after the CLI is done.
    out(`${ESC}[2GYour${ESC}[7GOAuth${ESC}[13Gtoken:\r\n${TOKEN.slice(0, 25)}`);
    setTimeout(() => {
      out(
        `${TOKEN.slice(25)}\r\n${ESC}[2GStore${ESC}[8Gthis${ESC}[13Gtoken${ESC}[19Gsecurely.\r\n`,
      );
      process.exit(0);
    }, 30);
  });
}
