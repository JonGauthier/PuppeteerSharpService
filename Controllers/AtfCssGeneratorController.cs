using Microsoft.AspNetCore.Mvc;
using PuppeteerSharpBrowser; // Namespace where your GenerateAtfCssAsync is defined
using System.Text.Json;
using System.Threading.Tasks;

namespace PuppeteerSharpService.Controllers
{
    [ApiController]
    [Route("[controller]")]
    public class AtfCssGeneratorController : ControllerBase
    {
        private readonly ILogger<AtfCssGeneratorController> _logger;

        public AtfCssGeneratorController(ILogger<AtfCssGeneratorController> logger)
        {
            _logger = logger;
        }

        public class BatchRequest { public List<string> Urls { get; set; } }

        [HttpPost("extractBatch")]
        public async Task<IActionResult> ExtractAtfCss([FromBody] BatchRequest payload)
        {
            if (payload.Urls == null || !payload.Urls.Any())
                return BadRequest("At least one URL is required.");

            try
            {
            var result = await AtfCssGenerator.BatchAtfCss(payload.Urls);
            return Ok(result);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error extracting ATF CSS.");
                return StatusCode(500, "An error occurred while extracting ATF CSS.");
            }
        }

    }

    public class RequestPayload
    {
        public string Url { get; set; }
    }
}