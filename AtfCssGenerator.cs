using PuppeteerSharp;
using System;
using System.Threading.Tasks;
using Newtonsoft.Json;
using System.Linq;
using System.Reflection.Metadata;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using AngleSharp.Css.Parser;
using AngleSharp.Css.Dom;
using System.Runtime.Intrinsics.X86;
using System.Text;

namespace PuppeteerSharpBrowser
{
    public class AtfCssGenerator
    {

        public class CssResult
        {
            public string GeneralCSS { get; set; }
            public string SubsCSS { get; set; }
        }

        // Run through our set of pages and compile the resulting CSS.
        public static async Task<CssResult> BatchAtfCss(IEnumerable<string> urls)
        {
            // Set up the parser and the hash sets so we can ensure that our CSS is unique.
            var options = new AngleSharp.Css.Parser.CssParserOptions
            {
                IsIncludingUnknownDeclarations = true
            };
            var parser = new CssParser(options);
            var rootPrps = new HashSet<string>(StringComparer.Ordinal);
            var rootPrpLst = new List<string>();
            var mediaGeneral = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
            var mediaGeneralLst = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            var mediaSubs = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
            var mediaSubsLst = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            var generalSet = new HashSet<string>(StringComparer.Ordinal);
            var subsSet = new HashSet<string>(StringComparer.Ordinal);
            bool isFirst = true;

            // Fetch the browser.
            BrowserFetcher browserFetch = new BrowserFetcher();
            await browserFetch.DownloadAsync();

            // Launch the browser.
            var browser = await Puppeteer.LaunchAsync(new LaunchOptions
            {
                Headless = true,
                AcceptInsecureCerts = true
            });

            // Create a page.
            var pg = await browser.NewPageAsync();

            // Loop through each url.
            foreach (var url in urls)
            { 
                
                // Set the page viewport to desktop.
                await pg.SetViewportAsync(new ViewPortOptions { Width = 1920, Height = 1080 });

                // Get the ATF CSS.
                var css = await GenerateAtfCssAsync(pg, url, isFirst);
                var sheet = parser.ParseStyleSheet(css);
                
                // Loop through the rules to add them into our sets.
                foreach (ICssRule rule in sheet.Rules)
                {
                    var txt = rule.CssText.Trim();
                    if (txt.Length == 0) continue;

                    // Handle :root selectors to weed out duplicate custom properties.
                    if (rule is ICssStyleRule styleRule && styleRule.SelectorText.Trim() == ":root")
                    {
                        foreach (var prp in styleRule.Style)
                        {
                            var prpCss = $"{prp.Name}: {prp.Value.Trim()};";
                            if (rootPrps.Add(prpCss)) rootPrpLst.Add(prpCss);
                        }
                    }
                    // Handle @Media breaks.
                    else if (rule is ICssMediaRule mediaRule)
                    {
                        // Grab the condition.
                        var cond = mediaRule.ConditionText.Trim();

                        // Add it into our hash sets and lists for both general and subs.
                        if (!mediaGeneral.ContainsKey(cond))
                        {
                            mediaGeneral[cond] = new HashSet<string>(StringComparer.Ordinal);
                            mediaGeneralLst[cond] = new List<string>();

                            mediaSubs[cond] = new HashSet<string>(StringComparer.Ordinal);
                            mediaSubsLst[cond] = new List<string>();
                        }

                        // Loop through the rules within the media to add them into our sets.
                        foreach (var r in mediaRule.Rules.OfType<ICssStyleRule>())
                        {
                            var sel = r.SelectorText.Trim();
                            var ruleTxt = r.CssText.Trim();

                            // If it's the first run, do the general buckets, otherwise, hit up the subs. 
                            if (isFirst)
                            {
                                // See if we can add the selector into our hash set. If it works, add the rule into our list.
                                if (mediaGeneral[cond].Add(sel)) mediaGeneralLst[cond].Add(ruleTxt);
                            }
                            else
                            {
                                // If the selector isn't in our general set, see if we can add the selector into our subs set. If it works, add the rule into our subs list.
                                if (!mediaGeneral[cond].Contains(sel) && mediaSubs[cond].Add(sel)) mediaSubsLst[cond].Add(ruleTxt);
                            }
                        }

                    }
                    // Handle normal rules.
                    else
                    {

                        // if this is the first run, assume it's our home page, and use the general CSS set.
                        if (isFirst) generalSet.Add(txt);
                        // When we're adding to the subsCss, make sure it doesn't exist in the general set.
                        else if (!generalSet.Contains(txt)) subsSet.Add(txt);
                    
                    }

                }
                
                // Set first to false so we know it's subpage time.
                if (isFirst) isFirst = false;
            }

            // Close the browser and page. 
            await pg.CloseAsync();
            await browser.CloseAsync();

            // Assemble the Minions (CSS)
            var genCss = new StringBuilder();
            
            // If we have a root, add them in.
            if (rootPrpLst.Count > 0)
            {
                genCss.AppendLine(":root {");
                foreach (var prp in rootPrpLst) genCss.AppendLine($"    {prp}");
                genCss.AppendLine("}");
            }

            // Add the normal rules from the general set in.
            foreach (var rule in generalSet) genCss.AppendLine(rule);

            // Handle the general medias.
            foreach (var media in mediaGeneralLst)
            { 
                genCss.AppendLine($"@media {media.Key} " + "{");
                foreach (var r in media.Value) genCss.AppendLine($" {r}");
                genCss.AppendLine("}");
            }

            // Now the Subs CSS
            var subsCss = new StringBuilder();
            foreach (var rule in subsSet) subsCss.AppendLine(rule);

            // Lastly, let's get the media for the subs.
            foreach (var media in mediaSubsLst)
            {
                subsCss.AppendLine($"@media {media.Key} " + "{");
                foreach (var r in media.Value) subsCss.AppendLine($"    {r}");
                subsCss.AppendLine("}");
            }

            return new CssResult
            {
                GeneralCSS = genCss.ToString(),
                SubsCSS = subsCss.ToString()
            };

        }

        public static async Task<string> GenerateAtfCssAsync(IPage pg, string url, bool isFirst)
        {
                       
            // Navigate to the page and wait for it to render
            await pg.GoToAsync(url, WaitUntilNavigation.Networkidle0);
            await pg.WaitForSelectorAsync("body");
            await Task.Delay(500);
            
            // Add the ATF CSS JS into the page.
            await pg.AddScriptTagAsync(new AddTagOptions
            {
                Path = "atf-css.js"
            });

            // Call the function that returns our ATF CSS.
            var usedCss = await pg.EvaluateFunctionAsync<string>("() => autoAtfFlattened()");

            // If this is our first page, run the additional checks for overlapping headers and logo size.
            if ( isFirst )
            {

                // Evaluate JS to get logo aspect ratio.
                var customDataJson = await pg.EvaluateFunctionAsync<string>(@"
() => {
const hdr = document.getElementById( 'HeaderZone' );
const hdrStl = (hdr) ? getComputedStyle( hdr ).position : '';
let hdrHeight = 0;
let padSel;
if ( hdrStl == 'absolute' || hdrStl == 'fixed' ) {
    hdrHeight = hdr.offsetHeight;
    const padEl = document.querySelector('main>form:first-child>section') || document.querySelector('main>section:first-child') || document.querySelector('main');
    padSel = padEl.getAttribute('id');
}

const logoSel = '.tp-lg';
const logo = document.querySelector(logoSel);
let asp = null;
let logoWid = null;
if (logo && logo.offsetWidth > 0) {
    asp = logo.offsetWidth / logo.offsetHeight;
    logoWid = logo.offsetWidth;
}
return JSON.stringify({
    hdrHeight: hdrHeight,
    padSel: padSel,
    logoAsp: asp,
    logoWidth: logoWid
});
}");
                // Parse the json from our logo and header checking. 
                dynamic customData = JsonConvert.DeserializeObject(customDataJson);
                double? logoAsp = (double?)customData.logoAsp;
                double? logoWid = (double?)customData.logoWidth;
                double? hdrHeight = (double?)customData.hdrHeight;
                // If we have a logo aspect ratio, add a CSS rule for it at the end.
                if (logoAsp.HasValue && logoAsp > 0)
                {
                    var roundedAsp = Math.Round(logoAsp.Value, 3);
                    var roundedWid = Math.Round(logoWid.Value, 3);
                    usedCss += $"\n.tp-lg img {{ aspect-ratio: {roundedAsp}; width: {roundedWid}px }}";
                }

                // Check to see if we had a header height. This means the header is positioned and we need to add paddings. 
                if (hdrHeight.HasValue && hdrHeight > 0)
                { 
                    // Get the rounded desktop height. 
                    var roundedHeight = Math.Round(hdrHeight.Value, 3);
                    var padSel = customData.padSel.ToString();

                    // Add the desktop CSS.
                    usedCss += $"\n@media screen and (min-width: 1280px) {{\n\t #{padSel} {{ padding-top: {roundedHeight}px; }}\n }}";

                    // Change the viewport so we can check mobile. 
                    await pg.SetViewportAsync(new ViewPortOptions { Width = 375, Height = 812 });
                    await Task.Delay(250);

                    var mobileData = await pg.EvaluateFunctionAsync<string>(@"
() => {
const hdr = document.getElementById('HeaderZone');
const hdrStl = getComputedStyle(hdr).position;
let hdrHeight = 0;
let padSel;
if (hdrStl == 'absolute' || hdrStl == 'fixed') {
    hdrHeight = hdr.offsetHeight;
    const padEl = document.querySelector('main>form:first-child>section') || document.querySelector('main>section:first-child') || document.querySelector('main');
    padSel = padEl.getAttribute('id');
}

return JSON.stringify({ 
    mblHeight: hdrHeight,
    padSel: padSel
});
}");
                    dynamic mblData = JsonConvert.DeserializeObject(mobileData);
                    double? mblHeight = (double?)mblData.hdrHeight;

                    // Check to see if we're overlapping on mobile. 
                    if (mblHeight.HasValue && mblHeight > 0)
                    {
                        // Get the rounded desktop height. 
                        var mblRoundedHeight = Math.Round(mblHeight.Value, 3);
                        var mblPadSel = mblData.padSel.ToString();

                        // Add the desktop CSS.
                        usedCss += $"\n@media screen and (max-width: 1279px) {{\n\t #{mblPadSel} {{ padding-top: {mblRoundedHeight}px; }}\n }}";

                    }

                }
            }

            return usedCss;
        }
    }
}