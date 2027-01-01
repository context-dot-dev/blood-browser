// Values for the operations that ops.py and calls.py measure.
const re = /harbor/i, hit = 'Harbor Juniper', late = 'Mr. Harbor', miss = 'Willow Creek', code = 'AB-1234',
  long = 'abc.'.repeat(256) + 'abc:Error', s = 'Error:422 &\nabc:Error';
const lit = /Error/, litg = /Error/g, cap = /(Error):(\d+)/, capg = /(Error):(\d+)/g, named = /(?<key>Error):(?<id>\d+)/,
  alt = /warn|Error|debug/, la = /Error(?=:)/, lb = /(?<=:)42/, sticky = /Error/y, none = /Zed/g, one = /&/g;
const run = /\d+/, shape = /^[A-Z]{2}-\d+$/;
function id(x) { return x; }
const arr = [1, 2, 3];
