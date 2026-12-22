import "server-only";

/**
 * Prints an HTML document to a PDF with headless Chrome.
 *
 * On Vercel the browser comes from @sparticuz/chromium, a build made to fit a
 * serverless function. Locally, CHROME_EXECUTABLE_PATH can point at any
 * installed Chrome or Chromium instead, which saves unpacking it on every run.
 */
export async function htmlToPdf(html: string, footerLabel: string): Promise<Uint8Array> {
  const [{ default: chromium }, puppeteer] = await Promise.all([
    import("@sparticuz/chromium"),
    import("puppeteer-core"),
  ]);

  const executablePath = process.env.CHROME_EXECUTABLE_PATH || (await chromium.executablePath());
  const browser = await puppeteer.launch({
    args: process.env.CHROME_EXECUTABLE_PATH ? ["--no-sandbox"] : chromium.args,
    executablePath,
    headless: true,
  });

  try {
    const page = await browser.newPage();
    // Wait for the web fonts: without them Arabic falls back to boxes, since
    // the serverless Chrome ships with no Arabic font of its own.
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      // Latin only: the footer is drawn outside the page's fonts.
      footerTemplate: `<div style="width:100%;font-size:7px;color:#8A97AB;padding:0 12mm;display:flex;justify-content:space-between;font-family:Arial,sans-serif"><span>${footerLabel}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
    return pdf;
  } finally {
    await browser.close();
  }
}
