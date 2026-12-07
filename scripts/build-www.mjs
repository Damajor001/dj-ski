// Copies the web app into www/ for the Capacitor Android build and adds the Capacitor runtime.
// Since v1.1 the app loads https://dj-ski.pages.dev (server.url) so YouTube sees a real https origin
// and web fixes reach the app without a new APK; www/ holds the offline page and a bundled copy.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
const out = 'www';
rmSync(out, { recursive: true, force: true }); mkdirSync(out);
for (const p of ['index.html', 'offline.html', 'manifest.webmanifest', 'css', 'js', 'icons', 'fonts']) cpSync(p, `${out}/${p}`, { recursive: true });
copyFileSync('node_modules/@capacitor/core/dist/capacitor.js', `${out}/capacitor.js`);
let html = readFileSync(`${out}/index.html`, 'utf8');
html = html.replace('<script type="module" src="js/app.js"></script>', '<script src="capacitor.js"></script>\n<script type="module" src="js/app.js"></script>');
html = html.replace(/\s*<a class="get-app"[\s\S]*?<\/a>\n/, '\n'); // no download card inside the app
if (!html.includes('capacitor.js')) throw new Error('could not inject capacitor.js');
writeFileSync(`${out}/index.html`, html);
console.log('www ready');
