// Stands in for `cursor-agent login` / `logout` in tests (F23). The person's approval in the
// browser is a file the test creates. Usage: fake-cursor-login.mjs <mode> <approval file> [env file]
//   ok       prints the link, waits for the approval file, says it signed in and exits 0
//   deny     prints the link, waits for the approval file and then exits 1
//   already  exits 0 at once, without a link (the account was signed in already)
//   evil     prints a link to a host that is not Cursor's, and waits
//   silent   prints nothing and waits
//   logout   exits 0
/* global process, setInterval, clearInterval, console */
import { existsSync, writeFileSync } from 'node:fs';

const [mode = 'ok', approval = '', envFile] = process.argv.slice(2);
const ESC = '\x1b';
const LINK = 'https://cursor.com/loginDeepControl?challenge=abc123_-XYZ&uuid=0b6e5c1e&mode=login';

if (envFile) writeFileSync(envFile, JSON.stringify(process.env));

const out = (text) => process.stdout.write(text);
const waitForApproval = (then) => {
  const timer = setInterval(() => {
    if (!existsSync(approval)) return;
    clearInterval(timer);
    then();
  }, 30);
};

if (mode === 'logout' || mode === 'already') {
  console.log(mode === 'logout' ? 'Logged out' : 'Already logged in');
  process.exit(0);
} else if (mode === 'silent') {
  setInterval(() => undefined, 1000);
} else if (mode === 'evil') {
  out(`${ESC}]8;;https://evil.example/phish\x07https://evil.example/phish${ESC}]8;;\x07\r\n`);
  setInterval(() => undefined, 1000);
} else {
  out(`${ESC}[2GOpening${ESC}[10Gbrowser${ESC}[18Gto${ESC}[21Gsign${ESC}[26Gin...\r\n`);
  out(
    `${ESC}[2GIf${ESC}[5Gthe${ESC}[9Gbrowser${ESC}[17Gdoes${ESC}[22Gnot${ESC}[26Gopen,${ESC}[33Gvisit:\r\n`,
  );
  out(`${ESC}]8;id=1;${LINK}\x07${ESC}[38;5;246m${LINK}${ESC}[39m${ESC}]8;;\x07\r\n`);
  waitForApproval(() => {
    if (mode === 'deny') process.exit(1);
    out(`${ESC}[32m✓${ESC}[39m Logged in successfully\r\n`);
    process.exit(0);
  });
}
