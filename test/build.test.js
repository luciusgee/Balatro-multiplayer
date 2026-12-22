// The update prompt compares these two, so they must match.
const fs = require('fs');
const v = (f) => /joker-royale-v\d+/.exec(fs.readFileSync(__dirname + '/../' + f, 'utf8'))[0];
if (v('sw.js') !== v('js/app.js')) { console.error('version mismatch', v('sw.js'), v('js/app.js')); process.exit(1); }
console.log('build version matches: ' + v('sw.js'));
