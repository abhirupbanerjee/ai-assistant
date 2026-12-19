// Independent synthetic expectations. This pilot does not determine a legal cutoff.
const { bfiu } = require('../src/lib/projects/bfiu');
const questions = [
  ['K05 on time?', '80%'],
  ['K05 in Q2', '90%'],
  ['K05 for the gaming sector in Q2 2026', '75%'],
  ['K05 for Abaco?', 'Geographic breakdown is unavailable'],
  ['K050', 'Unknown metric'],
  ['K05 and K06 in Q3 2026', '90%'],
  ['K05 Gaming Q3', '50%'],
  ['K05 Q4', 'Specify a unique quarter'],
].map(([question, term]) => ({ question, expected: [term], scope: 'Sector' }));
module.exports = { bfiu, questions };
