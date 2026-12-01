import { checkOperatorPasscode } from './auth/operatorPasscode.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const supplied = process.argv[2];

if (supplied === undefined) {
  console.log('OPERATOR_PASSCODE is configured. No users are stored.');
} else if (!checkOperatorPasscode(supplied, config.OPERATOR_PASSCODE)) {
  console.error('Operator passcode rejected.');
  process.exit(1);
} else {
  console.log('Operator passcode accepted. No users are stored.');
}
