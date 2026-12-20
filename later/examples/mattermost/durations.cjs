// Reads each video's real length in a browser and writes it beside the wall-clock length in results.json.
const fs = require('fs'); const { launch } = require('./lib.cjs');
(async () => {
  const R = JSON.parse(fs.readFileSync(__dirname + '/results.json')); const b = await launch(); const p = await b.newPage();
  await p.goto('file://' + __dirname + '/index.html');
  for (const [k, r] of Object.entries(R)) for (const v of r.videos) {
    v.duration = await p.evaluate(src => new Promise(res => { const el = document.createElement('video'); el.preload = 'metadata'; el.onloadedmetadata = () => { if (isFinite(el.duration)) res(el.duration); else { el.currentTime = 1e9; el.onseeked = () => res(el.currentTime); } }; el.onerror = () => res(null); el.src = src; }), v.file);
    console.log(k, v.person, 'wall', v.seconds, 'video', v.duration, 'diff', (v.seconds - v.duration).toFixed(1), 'lastStep', r.steps[r.steps.length - 1].t[v.person]);
  }
  fs.writeFileSync(__dirname + '/results.json', JSON.stringify(R, null, 2)); await b.close();
})();
