// Regenerates the "Play" + KAvach logo app tile icons (PWA, favicon, Apple touch icon)
// from public/kavach-logo.png with Playwright's Chromium. Approved palette only:
// #D51F43 / #A30F2D background, #D6A52B gold "P" and seam, white "lay".
// Usage: node scripts/generate-app-icons.cjs   (optional: CHROME_PATH=/path/to/chromium)
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const repo = path.resolve(__dirname, "..");
const logo = "data:image/png;base64," + fs.readFileSync(path.join(repo, "public/kavach-logo.png")).toString("base64");

function html(size, { maskable = false, rounded = false } = {}) {
  // Maskable icons keep content inside the central 80% safe zone.
  const pad = maskable ? 0.2 : 0.07;
  const inner = size * (1 - pad * 2);
  return `<!doctype html><html><head><style>
  html,body{margin:0;width:${size}px;height:${size}px;background:transparent}
  .tile{width:${size}px;height:${size}px;box-sizing:border-box;border-radius:${rounded ? size * 0.22 : 0}px;
    background:radial-gradient(circle at 50% 18%,#D51F43 0%,#A30F2D 70%);
    display:flex;align-items:center;justify-content:center;overflow:hidden}
  .inner{width:${inner}px;height:${inner}px;display:flex;flex-direction:column;align-items:center;justify-content:space-between}
  img{height:${inner * 0.6}px;width:auto;filter:drop-shadow(0 ${inner*0.01}px ${inner*0.02}px rgba(0,0,0,.35))}
  .word{position:relative;font-family:"Inter";font-weight:900;font-style:italic;color:#fff;
    font-size:${inner * 0.3}px;line-height:1;letter-spacing:-${inner*0.006}px;transform:skewX(-6deg);
    text-shadow:0 ${inner*0.012}px 0 rgba(23,28,38,.45)}
  .word span{color:#D6A52B}
  svg{position:absolute;left:-4%;bottom:-${inner*0.05}px;width:108%;height:${inner*0.09}px;overflow:visible}
  </style></head><body><div class="tile"><div class="inner">
  <img src="${logo}"/>
  <div class="word"><span>P</span>lay
    <svg viewBox="0 0 100 10" preserveAspectRatio="none"><path d="M2 3 Q50 11 98 3" fill="none" stroke="#D6A52B" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="3.2 2.4"/></svg>
  </div></div></div></body></html>`;
}

(async () => {
  const out = path.join(repo, "public/icons");
  fs.mkdirSync(out, { recursive: true });
  // CHROME_PATH lets the script reuse an already-installed Chromium.
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const jobs = [
    ["public/icons/icon-192.png", 192, {}],
    ["public/icons/icon-512.png", 512, {}],
    ["public/icons/icon-maskable-512.png", 512, { maskable: true }],
    ["app/apple-icon.png", 180, {}],
    ["app/icon.png", 64, { rounded: true }],
  ];
  for (const [file, size, opts] of jobs) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(html(size, opts));
    await page.waitForLoadState("load");
    await page.screenshot({ path: file.startsWith("/") ? file : path.join(repo, file), omitBackground: true });
  }
  await browser.close();
  console.log("ok");
})();
