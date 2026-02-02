/**
 * HTML page templates for the Closest Bike website.
 *
 * All pages are server-rendered — no client-side API calls.
 * The only client-side JS is the geolocation snippet on the landing page.
 */

// ── Shared ──────────────────────────────────────────────────────────

const CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  max-width: 700px;
  margin: 2rem auto;
  padding: 0 1rem;
  color: #1a1a1a;
  background: #fafafa;
}
h1 { margin-bottom: 0.5rem; }
p { margin-bottom: 1rem; }
table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
th, td { text-align: left; padding: 0.5rem 0.75rem; border-bottom: 1px solid #ddd; }
th { background: #f0f0f0; font-weight: 600; }
tr:hover { background: #f5f5f5; }
a { color: #0066cc; }
input { padding: 0.3rem 0.5rem; margin: 0 0.5rem; }
button { padding: 0.3rem 1rem; cursor: pointer; }
form { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
`;

/** HTML-escape a string to prevent XSS from third-party GBFS data. */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Landing page ────────────────────────────────────────────────────

export function landingPageHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Closest Bike</title>
  <style>${CSS}</style>
</head>
<body>
  <main>
    <h1>Closest Bike</h1>
    <p id="status">Requesting your location&hellip;</p>
    <form id="manual" style="display:none" action="/nearby" method="GET">
      <label>Lat <input name="lat" type="number" step="any" required></label>
      <label>Lon <input name="lon" type="number" step="any" required></label>
      <button type="submit">Search</button>
    </form>
  </main>
  <script>
    var status = document.getElementById('status');
    var manual = document.getElementById('manual');
    if (!navigator.geolocation) {
      status.textContent = 'Geolocation is not supported by your browser.';
      manual.style.display = '';
    } else {
      navigator.geolocation.getCurrentPosition(
        function(pos) {
          var lat = pos.coords.latitude.toFixed(6);
          var lon = pos.coords.longitude.toFixed(6);
          window.location.href = '/nearby?lat=' + lat + '&lon=' + lon;
        },
        function() {
          status.textContent = 'Location access denied. Enter coordinates manually:';
          manual.style.display = '';
        },
        { enableHighAccuracy: false, timeout: 10000 }
      );
    }
  </script>
</body>
</html>`;
}

// ── Nearby results page ─────────────────────────────────────────────

export interface NearbyResult {
  name: string;
  system_id: string;
  type: string;
  distance_km: number;
  capacity: number | null;
}

export function nearbyPageHtml(
  results: NearbyResult[],
  lat: number,
  lon: number,
): string {
  let body: string;

  if (results.length === 0) {
    body = `<p>No stations found nearby.</p>`;
  } else {
    const rows = results
      .map(
        (r, i) =>
          `<tr>
            <td>${i + 1}</td>
            <td>${esc(r.name)}</td>
            <td>${esc(r.system_id)}</td>
            <td>${esc(r.type)}</td>
            <td>${r.distance_km} km</td>
            <td>${r.capacity ?? "\u2014"}</td>
          </tr>`,
      )
      .join("\n");

    body = `
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Name</th>
          <th>System</th>
          <th>Type</th>
          <th>Distance</th>
          <th>Capacity</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Nearby Bikes</title>
  <style>${CSS}</style>
</head>
<body>
  <main>
    <h1>Nearby Bikes</h1>
    <p>${results.length} results near ${lat.toFixed(4)}, ${lon.toFixed(4)}</p>
    ${body}
    <p style="margin-top:1rem"><a href="/">&larr; Back</a></p>
  </main>
</body>
</html>`;
}

// ── Error page ──────────────────────────────────────────────────────

export function errorPageHtml(message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Error</title>
  <style>${CSS}</style>
</head>
<body>
  <main>
    <h1>Error</h1>
    <p>${esc(message)}</p>
    <p><a href="/">&larr; Back</a></p>
  </main>
</body>
</html>`;
}
