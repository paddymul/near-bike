/**
 * HTML page templates for the Closest Bike website.
 *
 * All pages are server-rendered — no client-side API calls.
 * The only client-side JS is the geolocation snippet on the landing page.
 */

import {
  type Locale,
  t,
  useImperial,
  languageSwitcherHtml,
} from "./i18n.js";
import { FAMOUS_LOCATIONS, type FamousLocation } from "./famous-locations.js";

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
.lang-switcher { position: absolute; top: 1rem; right: 1rem; }
.lang-switcher select { padding: 0.25rem 0.4rem; font-size: 0.85rem; border: 1px solid #ccc; border-radius: 4px; background: #fff; }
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

export function landingPageHtml(locale: Locale, url: URL): string {
  const s = t(locale);
  const langParam = locale !== "en" ? `&lang=${locale}` : "";

  // Serialize all famous locations for client-side JS
  const locationsJson = JSON.stringify(FAMOUS_LOCATIONS);

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(s.title)}</title>
  <style>${CSS}
  #preprompt { max-width: 500px; }
  #preprompt p { line-height: 1.5; color: #444; }
  #find-btn {
    display: inline-block; margin-top: 0.75rem; padding: 0.75rem 1.5rem;
    font-size: 1.1rem; font-weight: 600; color: #fff; background: #0066cc;
    border: none; border-radius: 6px; cursor: pointer;
  }
  #find-btn:hover { background: #0055aa; }
  #find-btn:disabled { background: #999; cursor: default; }
  #inapp-warning {
    display: none; background: #fff8e1; border: 1px solid #ffe082;
    border-radius: 6px; padding: 0.75rem 1rem; margin-bottom: 1rem; line-height: 1.5;
  }
  #inapp-warning strong { display: block; margin-bottom: 0.25rem; }
  #error-section { display: none; }
  #error-section p { margin-bottom: 0.75rem; line-height: 1.5; }
  #error-section a { color: #0066cc; }
  #error-msg { background: #fff0f0; border: 1px solid #fcc; border-radius: 6px; padding: 0.75rem 1rem; margin-bottom: 1rem; }
  #retry-btn {
    display: none; padding: 0.5rem 1rem; font-size: 0.95rem;
    color: #fff; background: #0066cc; border: none; border-radius: 4px; cursor: pointer;
    margin-bottom: 1rem;
  }
  #retry-btn:hover { background: #0055aa; }
  #locations-table { margin-top: 1rem; }
  #shuffle-btn { margin-top: 1rem; padding: 0.5rem 1rem; cursor: pointer; }
  </style>
</head>
<body style="position:relative">
  ${languageSwitcherHtml(locale, url)}
  <main>
    <h1>${esc(s.title)}</h1>

    <div id="preprompt">
      <div id="inapp-warning">
        <strong>${esc(s.inapp_warning)}</strong>
        ${esc(s.inapp_instructions)}
      </div>
      <p>${esc(s.preprompt_intro)}</p>
      <button id="find-btn" type="button">${esc(s.find_bikes_btn)}</button>
    </div>

    <div id="error-section">
      <p id="error-msg"></p>
      <button id="retry-btn" type="button">${esc(s.err_try_again)}</button>
      <p>${esc(s.err_fallback_intro)}</p>
      <table id="locations-table">
        <thead>
          <tr>
            <th>Location</th>
            <th>City</th>
            <th>Info</th>
          </tr>
        </thead>
        <tbody id="locations-body"></tbody>
      </table>
      <button id="shuffle-btn" type="button">Show Different Locations</button>
    </div>
  </main>
  <script>
    var allLocations = ${locationsJson};
    var langParam = '${langParam}';
    var STR = {
      locating: ${JSON.stringify(s.locating_status)},
      still_locating: ${JSON.stringify(s.still_locating_status)},
      no_geo: ${JSON.stringify(s.geolocation_unsupported)},
      err_denied: ${JSON.stringify(s.err_permission_denied)},
      err_timeout: ${JSON.stringify(s.err_timeout)},
      err_unavail: ${JSON.stringify(s.err_position_unavailable)}
    };

    // ── In-app browser detection ──
    (function() {
      var ua = navigator.userAgent || '';
      var inApp = /FBAN|FBAV|Instagram|Twitter|Line\\/|WhatsApp|Snapchat|LinkedIn|Pinterest|TikTok|Telegram|wv\\)/i.test(ua);
      if (inApp) {
        document.getElementById('inapp-warning').style.display = 'block';
      }
    })();

    // ── Famous locations (fallback) ──
    function shuffle(arr) {
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var temp = arr[i]; arr[i] = arr[j]; arr[j] = temp;
      }
      return arr;
    }

    function displayLocations() {
      var shuffled = shuffle(allLocations.slice());
      var selected = shuffled.slice(0, 10);
      var tbody = document.getElementById('locations-body');
      tbody.innerHTML = '';
      for (var i = 0; i < selected.length; i++) {
        var loc = selected[i];
        var tr = document.createElement('tr');
        var td1 = document.createElement('td');
        var a = document.createElement('a');
        a.href = '/nearby?lat=' + loc.lat.toFixed(6) + '&lon=' + loc.lon.toFixed(6) + langParam;
        a.textContent = loc.name;
        td1.appendChild(a);
        var td2 = document.createElement('td');
        td2.textContent = loc.city;
        var td3 = document.createElement('td');
        var wikiLink = document.createElement('a');
        wikiLink.href = loc.wiki;
        wikiLink.textContent = 'Wikipedia';
        wikiLink.target = '_blank';
        wikiLink.rel = 'noopener';
        td3.appendChild(wikiLink);
        tr.appendChild(td1);
        tr.appendChild(td2);
        tr.appendChild(td3);
        tbody.appendChild(tr);
      }
    }

    // ── Error display ──
    function showError(msg, allowRetry) {
      document.getElementById('preprompt').style.display = 'none';
      document.getElementById('error-msg').textContent = msg;
      document.getElementById('error-section').style.display = 'block';
      document.getElementById('retry-btn').style.display = allowRetry ? 'inline-block' : 'none';
      displayLocations();
    }

    // ── Geolocation with timeout retry ──
    var retriedTimeout = false;

    function requestLocation() {
      var btn = document.getElementById('find-btn');
      btn.disabled = true;
      btn.textContent = STR.locating;

      if (!navigator.geolocation) {
        showError(STR.no_geo, false);
        return;
      }

      navigator.geolocation.getCurrentPosition(onSuccess, onError, {
        enableHighAccuracy: false,
        timeout: 15000
      });
    }

    function onSuccess(pos) {
      var lat = pos.coords.latitude.toFixed(6);
      var lon = pos.coords.longitude.toFixed(6);
      window.location.href = '/nearby?lat=' + lat + '&lon=' + lon + langParam;
    }

    function onError(err) {
      // Timeout (code 3): auto-retry once with high accuracy + longer timeout
      if (err.code === 3 && !retriedTimeout) {
        retriedTimeout = true;
        var btn = document.getElementById('find-btn');
        btn.textContent = STR.still_locating;
        navigator.geolocation.getCurrentPosition(onSuccess, onError, {
          enableHighAccuracy: true,
          timeout: 30000
        });
        return;
      }

      var msg;
      var allowRetry = false;
      switch (err.code) {
        case 1: // PERMISSION_DENIED
          msg = STR.err_denied;
          break;
        case 3: // TIMEOUT (after retry)
          msg = STR.err_timeout;
          allowRetry = true;
          break;
        case 2: // POSITION_UNAVAILABLE
        default:
          msg = STR.err_unavail;
          allowRetry = true;
          break;
      }
      showError(msg, allowRetry);
    }

    // ── Wire up buttons ──
    document.getElementById('find-btn').addEventListener('click', requestLocation);
    document.getElementById('shuffle-btn').addEventListener('click', displayLocations);
    document.getElementById('retry-btn').addEventListener('click', function() {
      retriedTimeout = false;
      document.getElementById('error-section').style.display = 'none';
      document.getElementById('preprompt').style.display = 'block';
      var btn = document.getElementById('find-btn');
      btn.disabled = false;
      btn.textContent = ${JSON.stringify(s.find_bikes_btn)};
      requestLocation();
    });
  </script>
</body>
</html>`;
}

// ── Nearby results page ─────────────────────────────────────────────

export interface NearbyResult {
  name: string;
  system_id: string;
  type: string;
  lat: number;
  lon: number;
  distance_km: number;
  docks: number | null;
  bikes: number | null;
}

/**
 * Compute compass bearing from point A to point B.
 * Returns degrees 0–360 (0 = N, 90 = E, 180 = S, 270 = W).
 */
function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLon = (lon2 - lon1) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;

function compassDir(deg: number): string {
  return COMPASS[Math.round(deg / 22.5) % 16]!;
}

/** Format distance + direction, e.g. "300m WSW" or "1.2km NE" (metric) / "980ft WSW" or "0.7mi NE" (imperial). */
function distDir(queryLat: number, queryLon: number, r: NearbyResult, imperial: boolean): string {
  const meters = r.distance_km * 1000;
  let dist: string;
  if (imperial) {
    const feet = meters * 3.28084;
    const miles = r.distance_km * 0.621371;
    dist = feet < 5280
      ? `${Math.round(feet)}ft`
      : `${miles.toFixed(1)}mi`;
  } else {
    dist = meters < 1000
      ? `${Math.round(meters)}m`
      : `${r.distance_km}km`;
  }
  if (meters < 5) return dist; // too close for meaningful direction
  const dir = compassDir(bearing(queryLat, queryLon, r.lat, r.lon));
  return `${dist} ${dir}`;
}

export function nearbyPageHtml(
  results: NearbyResult[],
  lat: number,
  lon: number,
  locale: Locale,
  url: URL,
): string {
  const s = t(locale);
  const imperial = useImperial(locale);
  const langParam = locale !== "en" ? `&lang=${locale}` : "";
  let body: string;

  if (results.length === 0) {
    body = `<p>${esc(s.no_stations)}</p>`;
  } else {
    const rows = results
      .map(
        (r, i) =>
          `<tr>
            <td>${i + 1}</td>
            <td><a href="#" class="nav-link" data-lat="${r.lat}" data-lon="${r.lon}" data-name="${esc(r.name)}">${esc(r.name)}</a></td>
            <td>${esc(r.system_id)}</td>
            <td>${esc(r.type)}</td>
            <td>${distDir(lat, lon, r, imperial)}</td>
            <td>${r.bikes ?? "\u2014"}</td>
            <td>${r.docks ?? "\u2014"}</td>
          </tr>`,
      )
      .join("\n");

    body = `
    <table>
      <thead>
        <tr>
          <th>${s.th_num}</th>
          <th>${esc(s.th_name)}</th>
          <th>${esc(s.th_system)}</th>
          <th>${esc(s.th_type)}</th>
          <th>${esc(s.th_distance)}</th>
          <th>${esc(s.th_bikes)}</th>
          <th>${esc(s.th_docks)}</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>`;
  }

  const CRUMB_CSS = `
#crumb-panel{display:none;background:#fff;border:1px solid #ddd;border-radius:6px;padding:1rem;margin-top:1rem;position:relative}
#crumb-panel.open{display:block}
#crumb-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem}
#crumb-header h2{font-size:1rem;margin:0}
#crumb-endpoints{display:flex;gap:1.5rem;margin-bottom:0.75rem;font-size:0.9rem}
.crumb-endpoint{display:flex;align-items:center;gap:0.4rem}
.crumb-dot{width:10px;height:10px;border-radius:50%;display:inline-block}
.crumb-dot.start{background:#228b22}
.crumb-dot.station{background:#cc0000}
#crumb-canvas{width:100%;border:1px solid #eee;border-radius:4px;background:#f9f9f9}
#crumb-status{font-size:0.8rem;color:#888;margin-top:0.4rem}
#crumb-actions{display:flex;gap:0.5rem;margin-top:0.5rem}
#crumb-actions button{padding:0.25rem 0.6rem;font-size:0.8rem;cursor:pointer;border:1px solid #ccc;border-radius:3px;background:#fff}
#crumb-actions button:hover{background:#f0f0f0}
`;

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(s.nearby_title)}</title>
  <style>${CSS}${CRUMB_CSS}</style>
</head>
<body style="position:relative">
  ${languageSwitcherHtml(locale, url)}
  <main>
    <h1>${esc(s.nearby_title)}</h1>
    <p>
      ${results.length} ${esc(s.results_near)} ${lat.toFixed(4)}, ${lon.toFixed(4)}
      <button id="refresh" style="margin-left:0.5rem" onclick="refresh()">&#x21bb; ${esc(s.refresh)}</button>
    </p>
    ${body}

    <div id="crumb-panel">
      <div id="crumb-header">
        <h2>${esc(s.navigate)}</h2>
        <button onclick="closeCrumbs()" title="${esc(s.close)}">&times;</button>
      </div>
      <div id="crumb-endpoints">
        <span class="crumb-endpoint"><span class="crumb-dot start"></span> <span id="crumb-start-label">${esc(s.start)}</span></span>
        <span class="crumb-endpoint"><span class="crumb-dot station"></span> <span id="crumb-station-label"></span></span>
      </div>
      <canvas id="crumb-canvas" height="300"></canvas>
      <div id="crumb-status">${esc(s.waiting_gps)}</div>
      <div id="crumb-actions">
        <button onclick="clearCrumbs()">${esc(s.clear_crumbs)}</button>
      </div>
    </div>

    <p style="margin-top:1rem"><a href="/${locale !== "en" ? `?lang=${locale}` : ""}">&larr; ${esc(s.back)}</a></p>
  </main>
  <script>
    function refresh() {
      var btn = document.getElementById('refresh');
      btn.disabled = true;
      btn.textContent = ${JSON.stringify(s.locating)};
      if (!navigator.geolocation) {
        btn.textContent = ${JSON.stringify(s.no_geolocation)};
        return;
      }
      navigator.geolocation.getCurrentPosition(
        function(pos) {
          var lat = pos.coords.latitude.toFixed(6);
          var lon = pos.coords.longitude.toFixed(6);
          window.location.href = '/nearby?lat=' + lat + '&lon=' + lon + '${langParam}';
        },
        function() {
          btn.textContent = ${JSON.stringify(s.location_denied_btn)};
          btn.disabled = false;
        },
        { enableHighAccuracy: false, timeout: 10000 }
      );
    }

    // ── Breadcrumb navigation ──────────────────────────────────
    var crumbState = null; // { startLat, startLon, stationLat, stationLon, stationName, crumbs: [{lat,lon}], watchId, intervalId }
    var imperial = ${imperial};

    function openCrumbs(stationLat, stationLon, stationName) {
      // Stop any existing tracking
      if (crumbState) stopTracking();

      crumbState = {
        startLat: ${lat}, startLon: ${lon},
        stationLat: stationLat, stationLon: stationLon,
        stationName: stationName,
        crumbs: [],
        watchId: null, intervalId: null
      };

      document.getElementById('crumb-station-label').textContent = stationName;
      document.getElementById('crumb-status').textContent = ${JSON.stringify(s.waiting_gps)};
      document.getElementById('crumb-panel').classList.add('open');
      drawCanvas();
      startTracking();
    }

    function closeCrumbs() {
      stopTracking();
      document.getElementById('crumb-panel').classList.remove('open');
      crumbState = null;
    }

    function clearCrumbs() {
      if (!crumbState) return;
      crumbState.crumbs = [];
      drawCanvas();
      document.getElementById('crumb-status').textContent = ${JSON.stringify(s.waiting_gps)};
    }

    function stopTracking() {
      if (!crumbState) return;
      if (crumbState.intervalId) clearInterval(crumbState.intervalId);
      crumbState.intervalId = null;
    }

    function startTracking() {
      if (!navigator.geolocation || !crumbState) return;
      // Take first reading immediately
      pingGps();
      // Then every 60 seconds
      crumbState.intervalId = setInterval(pingGps, 60000);
    }

    function pingGps() {
      if (!crumbState) return;
      navigator.geolocation.getCurrentPosition(
        function(pos) {
          if (!crumbState) return;
          var c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          crumbState.crumbs.push(c);
          // Update start position to latest GPS for live tracking
          crumbState.startLat = c.lat;
          crumbState.startLon = c.lon;
          drawCanvas();
          var d = haversineDist(c.lat, c.lon, crumbState.stationLat, crumbState.stationLon);
          document.getElementById('crumb-status').textContent =
            crumbState.crumbs.length + ' crumb' + (crumbState.crumbs.length !== 1 ? 's' : '') +
            ' \u00b7 ' + formatDist(d);
        },
        function() {
          document.getElementById('crumb-status').textContent = ${JSON.stringify(s.location_denied_btn)};
        },
        { enableHighAccuracy: true, timeout: 15000 }
      );
    }

    function haversineDist(lat1, lon1, lat2, lon2) {
      var R = 6371;
      var dLat = (lat2 - lat1) * Math.PI / 180;
      var dLon = (lon2 - lon1) * Math.PI / 180;
      var a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function formatDist(km) {
      if (imperial) {
        var feet = km * 3280.84;
        if (feet < 5280) return Math.round(feet) + 'ft';
        return (km * 0.621371).toFixed(1) + 'mi';
      }
      var m = km * 1000;
      if (m < 1000) return Math.round(m) + 'm';
      return km.toFixed(1) + 'km';
    }

    function drawCanvas() {
      if (!crumbState) return;
      var canvas = document.getElementById('crumb-canvas');
      var ctx = canvas.getContext('2d');
      // Set canvas pixel size to match CSS size
      var rect = canvas.getBoundingClientRect();
      canvas.width = rect.width * (window.devicePixelRatio || 1);
      canvas.height = 300 * (window.devicePixelRatio || 1);
      ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
      var W = rect.width;
      var H = 300;

      ctx.clearRect(0, 0, W, H);

      // Collect all points for bounding box
      var pts = [
        { lat: crumbState.startLat, lon: crumbState.startLon },
        { lat: crumbState.stationLat, lon: crumbState.stationLon }
      ];
      for (var i = 0; i < crumbState.crumbs.length; i++) {
        pts.push(crumbState.crumbs[i]);
      }

      var minLat = pts[0].lat, maxLat = pts[0].lat;
      var minLon = pts[0].lon, maxLon = pts[0].lon;
      for (var i = 1; i < pts.length; i++) {
        if (pts[i].lat < minLat) minLat = pts[i].lat;
        if (pts[i].lat > maxLat) maxLat = pts[i].lat;
        if (pts[i].lon < minLon) minLon = pts[i].lon;
        if (pts[i].lon > maxLon) maxLon = pts[i].lon;
      }

      // Add 20% padding
      var latSpan = maxLat - minLat || 0.001;
      var lonSpan = maxLon - minLon || 0.001;
      var pad = 0.2;
      minLat -= latSpan * pad; maxLat += latSpan * pad;
      minLon -= lonSpan * pad; maxLon += lonSpan * pad;
      latSpan = maxLat - minLat;
      lonSpan = maxLon - minLon;

      // Project lat/lon to canvas x/y (lon→x, lat→y inverted)
      function toX(lon) { return ((lon - minLon) / lonSpan) * W; }
      function toY(lat) { return H - ((lat - minLat) / latSpan) * H; }

      // Draw crumb trail (line connecting crumbs)
      if (crumbState.crumbs.length > 1) {
        ctx.beginPath();
        ctx.strokeStyle = '#999';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.moveTo(toX(crumbState.crumbs[0].lon), toY(crumbState.crumbs[0].lat));
        for (var i = 1; i < crumbState.crumbs.length; i++) {
          ctx.lineTo(toX(crumbState.crumbs[i].lon), toY(crumbState.crumbs[i].lat));
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Draw crumb dots
      for (var i = 0; i < crumbState.crumbs.length; i++) {
        var cx = toX(crumbState.crumbs[i].lon);
        var cy = toY(crumbState.crumbs[i].lat);
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, 2 * Math.PI);
        ctx.fillStyle = '#666';
        ctx.fill();
      }

      // Draw start marker (green)
      var sx = toX(crumbState.startLon);
      var sy = toY(crumbState.startLat);
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, 2 * Math.PI);
      ctx.fillStyle = '#228b22';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('S', sx, sy);

      // Draw station marker (red)
      var dx = toX(crumbState.stationLon);
      var dy = toY(crumbState.stationLat);
      ctx.beginPath();
      ctx.arc(dx, dy, 7, 0, 2 * Math.PI);
      ctx.fillStyle = '#cc0000';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('B', dx, dy);
    }

    // Wire up station name clicks
    document.querySelectorAll('.nav-link').forEach(function(link) {
      link.addEventListener('click', function(e) {
        e.preventDefault();
        var lat = parseFloat(this.getAttribute('data-lat'));
        var lon = parseFloat(this.getAttribute('data-lon'));
        var name = this.getAttribute('data-name');
        openCrumbs(lat, lon, name);
      });
    });
  </script>
</body>
</html>`;
}

// ── Ingest status page ──────────────────────────────────────────────

export interface IngestStatusData {
  generated_at: string;
  n: number;
  summary: {
    total_systems: number;
    enabled: number;
    disabled: number;
    with_successful_crawl: number;
    never_fetched: number;
    currently_failing: number;
    total_consecutive_fails: number;
    plan_dirty: boolean;
  };
  tiles: {
    plan_boxes: number;
    existing_tiles: number;
    missing_tiles: string[];
    orphan_tiles: string[];
  };
  recent_crawls: Array<{
    system_id: string;
    last_success_at: string;
    age: string;
    host: string | null;
    consecutive_fails: number;
    last_content_hash: string | null;
  }>;
  oldest_crawls: Array<{
    system_id: string;
    last_success_at: string;
    age: string;
    host: string | null;
    consecutive_fails: number;
  }>;
  failing_systems: Array<{
    system_id: string;
    consecutive_fails: number;
    last_failure_at: string | null;
    last_success_at: string | null;
    host: string | null;
    enabled: boolean;
  }>;
  never_fetched: string[];
  upcoming_crawls: Array<{
    system_id: string;
    last_success_at: string;
    interval_s: number;
    next_due_at: string;
    due_in: string;
    overdue: boolean;
    host: string | null;
  }>;
}

const STATUS_CSS = `
.cards { display:flex; flex-wrap:wrap; gap:0.75rem; margin:1rem 0; }
.card { background:#fff; border:1px solid #ddd; border-radius:6px;
        padding:0.6rem 0.9rem; min-width:120px; }
.card .label { font-size:0.8rem; color:#666; }
.card .value { font-size:1.3rem; font-weight:700; }
.warn { color:#cc6600; }
.ok { color:#228b22; }
.err { color:#cc0000; }
h2 { margin-top:1.5rem; margin-bottom:0.5rem; }
.meta { color:#888; font-size:0.85rem; margin-bottom:0.5rem; }
.tags { display:flex; flex-wrap:wrap; gap:0.3rem; margin:0.5rem 0; }
.tag { background:#fee; color:#c33; padding:0.15rem 0.5rem;
       border-radius:3px; font-size:0.8rem; font-family:monospace; }
.mono { font-family:monospace; font-size:0.85rem; }
.dim { color:#999; }
`;

function card(label: string, value: string | number, cls = ""): string {
  return `<div class="card"><div class="label">${label}</div><div class="value ${cls}">${value}</div></div>`;
}

function tableSection(
  title: string,
  headers: string[],
  rows: string[][],
): string {
  if (rows.length === 0) {
    return `<h2>${title}</h2><p class="dim">None</p>`;
  }
  const thead = headers.map((h) => `<th>${h}</th>`).join("");
  const tbody = rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`,
    )
    .join("\n");
  return `<h2>${title}</h2>
    <table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`;
}

export function ingestStatusPageHtml(data: IngestStatusData): string {
  const { summary: s, tiles: t } = data;

  const summaryCards = [
    card("Total Systems", s.total_systems),
    card("Enabled", s.enabled, "ok"),
    card("Crawled", s.with_successful_crawl),
    card("Never Fetched", s.never_fetched, s.never_fetched > 0 ? "warn" : ""),
    card("Failing", s.currently_failing, s.currently_failing > 0 ? "err" : ""),
    card("Plan Dirty", s.plan_dirty ? "Yes" : "No", s.plan_dirty ? "warn" : ""),
    card("Tiles", `${t.existing_tiles}/${t.plan_boxes}`, t.missing_tiles.length > 0 ? "warn" : "ok"),
  ].join("\n");

  const missingSection =
    t.missing_tiles.length > 0
      ? `<h2>Missing Tiles (${t.missing_tiles.length})</h2>
         <div class="tags">${t.missing_tiles.map((id) => `<span class="tag">${esc(id)}</span>`).join("")}</div>`
      : "";

  const recentRows = data.recent_crawls.map((r, i) => [
    String(i + 1),
    `<span class="mono">${esc(r.system_id)}</span>`,
    r.age,
    `<span class="mono dim">${esc(r.host ?? "\u2014")}</span>`,
    r.consecutive_fails > 0 ? `<span class="err">${r.consecutive_fails}</span>` : "0",
  ]);

  const oldestRows = data.oldest_crawls.map((r, i) => [
    String(i + 1),
    `<span class="mono">${esc(r.system_id)}</span>`,
    r.age,
    `<span class="mono dim">${esc(r.host ?? "\u2014")}</span>`,
    r.consecutive_fails > 0 ? `<span class="err">${r.consecutive_fails}</span>` : "0",
  ]);

  const failingRows = data.failing_systems.map((r, i) => [
    String(i + 1),
    `<span class="mono">${esc(r.system_id)}</span>`,
    `<span class="err">${r.consecutive_fails}</span>`,
    r.last_failure_at ?? "\u2014",
    r.last_success_at ?? "never",
    `<span class="mono dim">${esc(r.host ?? "\u2014")}</span>`,
    r.enabled ? "yes" : `<span class="warn">no</span>`,
  ]);

  const upcomingRows = data.upcoming_crawls.map((r, i) => [
    String(i + 1),
    `<span class="mono">${esc(r.system_id)}</span>`,
    r.overdue ? `<span class="warn">overdue</span>` : r.due_in,
    `${r.interval_s}s`,
    `<span class="mono dim">${esc(r.host ?? "\u2014")}</span>`,
  ]);

  const neverSection =
    data.never_fetched.length === 0
      ? `<h2>Never Fetched</h2><p class="dim">All systems have been crawled at least once.</p>`
      : data.never_fetched.length <= 50
        ? `<h2>Never Fetched (${data.never_fetched.length})</h2>
           <p class="mono dim">${data.never_fetched.map(esc).join(", ")}</p>`
        : `<h2>Never Fetched (${data.never_fetched.length})</h2>
           <p class="dim">${data.never_fetched.length} systems have never been crawled.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ingest Status</title>
  <style>${CSS}${STATUS_CSS}</style>
</head>
<body>
  <main>
    <h1>Ingest Status</h1>
    <p class="meta">Generated ${esc(data.generated_at)} | n=${data.n}</p>

    <div class="cards">${summaryCards}</div>

    ${missingSection}

    ${tableSection(
      `Recent Crawls (${data.recent_crawls.length})`,
      ["#", "System", "Age", "Host", "Fails"],
      recentRows,
    )}

    ${tableSection(
      `Upcoming Crawls (${data.upcoming_crawls.length})`,
      ["#", "System", "Due In", "Interval", "Host"],
      upcomingRows,
    )}

    ${tableSection(
      `Oldest Crawls (${data.oldest_crawls.length})`,
      ["#", "System", "Age", "Host", "Fails"],
      oldestRows,
    )}

    ${tableSection(
      `Failing Systems (${data.failing_systems.length})`,
      ["#", "System", "Fails", "Last Failure", "Last Success", "Host", "Enabled"],
      failingRows,
    )}

    ${neverSection}

    <details style="margin-top:1.5rem">
      <summary style="cursor:pointer;font-weight:600">Glossary</summary>
      <dl style="margin-top:0.5rem;line-height:1.6">
        <dt><strong>Plan Dirty</strong></dt>
        <dd>A system's station geometry (station_information feed) changed since the last planner run.
            The planner needs to re-run to update box assignments and rebuild affected tiles.
            In local dev, run <code>curl "http://localhost:8787/planner/run?sync=true"</code>.
            In production, the 10-minute cron handles this automatically.</dd>
        <dt><strong>Tiles N/M</strong></dt>
        <dd>N tiles currently exist in KV out of M boxes in the current plan.
            Missing tiles need to be built by running the planner with sync mode (local)
            or waiting for the tile-build queue (production).</dd>
        <dt><strong>Never Fetched</strong></dt>
        <dd>Systems that have schedule entries (from <code>/ingest/init</code>) but have
            never been successfully crawled. Run <code>/ingest/run?sync=true&amp;limit=N</code>
            to fetch them.</dd>
        <dt><strong>Consecutive Fails</strong></dt>
        <dd>Number of fetch attempts that failed in a row. Triggers exponential backoff
            (doubles each failure, max 1 hour) before the system is retried.</dd>
      </dl>
    </details>

    <p style="margin-top:1rem">
      <a href="/ingest/status">JSON</a> |
      <a href="/ingest/status?format=html">HTML</a> |
      <a href="/">&larr; Home</a>
    </p>
  </main>
</body>
</html>`;
}

// ── Systems page ─────────────────────────────────────────────────────

export interface SystemsPageData {
  generated_at: string;
  total: number;
  crawled: number;
  never_fetched: number;
  failing: number;
  systems: Array<{
    system_id: string;
    name: string;
    location: string;
    country_code: string;
    lat: number | null;
    lon: number | null;
    last_success_at: string | null;
    last_success_age: string | null;
    last_failure_at: string | null;
    last_failure_age: string | null;
    station_count: number | null;
    bike_count: number | null;
    consecutive_fails: number;
    enabled: boolean;
  }>;
}

const SYSTEMS_CSS = `
.search{margin:0.5rem 0 1rem;padding:0.4rem 0.6rem;width:100%;max-width:400px;font-size:0.95rem;border:1px solid #ccc;border-radius:4px}
td.num{text-align:right;font-variant-numeric:tabular-nums}
.coords{font-size:0.8rem;color:#666}
`;

export function systemsPageHtml(data: SystemsPageData): string {
  const s = data;

  const summaryCards = [
    card("Total", s.total),
    card("Crawled", s.crawled, s.crawled > 0 ? "ok" : ""),
    card("Never Fetched", s.never_fetched, s.never_fetched > 0 ? "warn" : ""),
    card("Failing", s.failing, s.failing > 0 ? "err" : ""),
  ].join("\n");

  const rows = s.systems
    .map((sys, i) => {
      const coords =
        sys.lat !== null && sys.lon !== null
          ? `<span class="coords">${sys.lat.toFixed(3)}, ${sys.lon.toFixed(3)}</span>`
          : "\u2014";
      const lastCrawl = sys.last_success_age ?? "never";
      const lastError = sys.last_failure_age ?? "\u2014";
      const stations =
        sys.station_count !== null ? String(sys.station_count) : "\u2014";
      const bikes =
        sys.bike_count !== null ? String(sys.bike_count) : "\u2014";
      const failCls = sys.consecutive_fails > 0 ? ' class="err"' : "";

      return `<tr>
      <td class="num">${i + 1}</td>
      <td><a href="/bikeshare-systems/${esc(sys.system_id)}"><span class="mono">${esc(sys.system_id)}</span></a><br>${esc(sys.name)}</td>
      <td>${esc(sys.location)}</td>
      <td>${esc(sys.country_code)}</td>
      <td>${coords}</td>
      <td>${lastCrawl}</td>
      <td${failCls}>${lastError}</td>
      <td class="num">${stations}</td>
      <td class="num">${bikes}</td>
    </tr>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Systems (${s.total})</title>
  <style>${CSS}${STATUS_CSS}${SYSTEMS_CSS}</style>
</head>
<body>
  <main>
    <h1>Systems Directory</h1>
    <p class="meta">Generated ${esc(s.generated_at)} | ${s.systems.length} shown</p>

    <div class="cards">${summaryCards}</div>

    <input class="search" type="text" placeholder="Filter by name, city, country, or system ID..." id="q" oninput="filterRows()">

    <table>
      <thead>
        <tr>
          <th>#</th><th>System</th><th>City</th><th>Country</th>
          <th>Centroid</th><th>Last Crawl</th><th>Last Error</th>
          <th>Stations</th><th>Bikes</th>
        </tr>
      </thead>
      <tbody id="tbody">
        ${rows}
      </tbody>
    </table>

    <p style="margin-top:1rem">
      <a href="/systems/status">JSON</a> |
      <a href="/systems/status?format=html">HTML</a> |
      <a href="/ingest/status?format=html">Ingest Status</a> |
      <a href="/">&larr; Home</a>
    </p>
  </main>
  <script>
    function filterRows(){
      const q=document.getElementById("q").value.toLowerCase();
      const rows=document.getElementById("tbody").getElementsByTagName("tr");
      for(const r of rows){r.style.display=r.textContent.toLowerCase().includes(q)?"":"none";}
    }
  </script>
</body>
</html>`;
}

// ── Tiles status page ────────────────────────────────────────────────

export interface TilesStatusData {
  generated_at: string;
  total_tiles: number;
  total_systems: number;
  total_points: number;
  num_cohorts: number;
  cycle_minutes: number;
  tiles: Array<{
    boxId: string;
    cohort: number;
    next_crawl_minute: number;
    systems_count: number;
    system_ids: string[];
    center: { lat: number; lon: number };
    bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number };
    has_tile_data: boolean;
    oldest_station_age: string | null;
    newest_station_age: string | null;
  }>;
}

const TILES_CSS = `
td.num{text-align:right;font-variant-numeric:tabular-nums}
.search{margin:0.5rem 0 1rem;padding:0.4rem 0.6rem;width:100%;max-width:400px;font-size:0.95rem;border:1px solid #ccc;border-radius:4px}
.bbox{font-size:0.75rem;color:#888;white-space:nowrap}
.center{font-size:0.85rem;white-space:nowrap}
`;

export function tilesStatusPageHtml(data: TilesStatusData): string {
  const summaryCards = [
    card("Tiles", data.total_tiles),
    card("Systems", data.total_systems),
    card("Cohorts", data.num_cohorts),
    card("Cycle", `${data.cycle_minutes}m`),
  ].join("\n");

  const rows = data.tiles
    .map((t, i) => {
      const cohortCls = "";
      const oldestAge = t.oldest_station_age ?? "\u2014";
      const newestAge = t.newest_station_age ?? "\u2014";
      const tileCls = t.has_tile_data ? "" : ' class="warn"';

      return `<tr>
      <td class="num">${i + 1}</td>
      <td><a href="/tiles/${esc(t.boxId)}" class="mono">${esc(t.boxId)}</a></td>
      <td class="num${cohortCls}">${t.cohort}</td>
      <td class="num">:${String(t.next_crawl_minute).padStart(2, "0")}</td>
      <td class="num">${t.systems_count}</td>
      <td><span class="center">${t.center.lat.toFixed(2)}, ${t.center.lon.toFixed(2)}</span></td>
      <td${tileCls}>${t.has_tile_data ? "yes" : "no"}</td>
      <td>${newestAge}</td>
      <td>${oldestAge}</td>
      <td class="mono dim" style="font-size:0.75rem">${t.system_ids.slice(0, 3).map(esc).join(", ")}${t.system_ids.length > 3 ? ` +${t.system_ids.length - 3}` : ""}</td>
    </tr>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tiles (${data.total_tiles})</title>
  <style>${CSS}${STATUS_CSS}${TILES_CSS}</style>
</head>
<body>
  <main>
    <h1>Tile Status</h1>
    <p class="meta">Generated ${esc(data.generated_at)} | ${data.total_tiles} tiles across ${data.num_cohorts} cohorts (${data.cycle_minutes}-min cycle)</p>

    <div class="cards">${summaryCards}</div>

    <input class="search" type="text" placeholder="Filter by box ID, system ID..." id="q" oninput="filterRows()">

    <table>
      <thead>
        <tr>
          <th>#</th><th>Box ID</th><th>Cohort</th><th>Next</th>
          <th>Systems</th><th>Center</th><th>Built</th>
          <th>Newest</th><th>Oldest</th><th>Systems</th>
        </tr>
      </thead>
      <tbody id="tbody">
        ${rows}
      </tbody>
    </table>

    <p style="margin-top:1rem">
      <a href="/tiles/status">JSON</a> |
      <a href="/tiles/status?format=html">HTML</a> |
      <a href="/ingest/status?format=html">Ingest Status</a> |
      <a href="/systems/status?format=html">Systems</a> |
      <a href="/">&larr; Home</a>
    </p>
  </main>
  <script>
    function filterRows(){
      const q=document.getElementById("q").value.toLowerCase();
      const rows=document.getElementById("tbody").getElementsByTagName("tr");
      for(const r of rows){r.style.display=r.textContent.toLowerCase().includes(q)?"":"none";}
    }
  </script>
</body>
</html>`;
}

// ── Bikeshare system detail page ─────────────────────────────────────

export interface BikeshareSystemData {
  system_id: string;
  name: string;
  location: string;
  country_code: string;
  url: string;
  auto_discovery_url: string;
  fetched_at: string | null;
  fetched_age: string | null;
  errors: string[];
  station_count: number;
  bike_count: number;
  dock_count: number;
  free_bike_count: number;
  centroid: { lat: number; lon: number } | null;
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number } | null;
  stations: Array<{
    station_id: string;
    name: string;
    lat: number;
    lon: number;
    bikes: number;
    docks: number | null;
    capacity: number | null;
  }>;
  free_bikes: Array<{
    bike_id: string;
    lat: number;
    lon: number;
    vehicle_type_id: string | null;
    is_reserved: boolean;
    is_disabled: boolean;
  }>;
}

const SYSTEM_DETAIL_CSS = `
.info-grid { display:grid; grid-template-columns:auto 1fr; gap:0.3rem 1rem; margin:1rem 0; }
.info-grid dt { font-weight:600; color:#666; }
.info-grid dd { margin:0; }
.error-list { background:#fff0f0; border:1px solid #fcc; padding:0.5rem 1rem; margin:1rem 0; border-radius:4px; }
.error-list li { color:#c33; font-family:monospace; font-size:0.85rem; }
.map-link { display:inline-block; margin-top:0.5rem; padding:0.3rem 0.6rem; background:#0066cc; color:#fff; text-decoration:none; border-radius:4px; font-size:0.85rem; }
.map-link:hover { background:#0055aa; }
td.num { text-align:right; font-variant-numeric:tabular-nums; }
.station-name { max-width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.search { margin:0.5rem 0 1rem; padding:0.4rem 0.6rem; width:100%; max-width:400px; font-size:0.95rem; border:1px solid #ccc; border-radius:4px; }
.tabs { display:flex; gap:0.5rem; margin:1rem 0; }
.tab { padding:0.4rem 0.8rem; background:#eee; border:none; cursor:pointer; border-radius:4px 4px 0 0; }
.tab.active { background:#fff; border:1px solid #ddd; border-bottom:none; }
.tab-content { display:none; }
.tab-content.active { display:block; }
`;

export function bikeshareSystemPageHtml(data: BikeshareSystemData): string {
  const hasStations = data.stations.length > 0;
  const hasFreeBikes = data.free_bikes.length > 0;

  const summaryCards = [
    card("Stations", data.station_count),
    card("Bikes at Stations", data.bike_count),
    card("Free Bikes", data.free_bike_count),
    card("Total Docks", data.dock_count),
  ].join("\n");

  const stationRows = data.stations
    .slice(0, 500)
    .map((s, i) => {
      const mapUrl = `https://www.google.com/maps?q=${s.lat},${s.lon}`;
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="station-name" title="${esc(s.name)}">${esc(s.name)}</td>
        <td class="num">${s.bikes}</td>
        <td class="num">${s.docks ?? "—"}</td>
        <td class="num">${s.capacity ?? "—"}</td>
        <td><a href="${mapUrl}" target="_blank">${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</a></td>
      </tr>`;
    })
    .join("\n");

  const freeBikeRows = data.free_bikes
    .slice(0, 500)
    .map((b, i) => {
      const mapUrl = `https://www.google.com/maps?q=${b.lat},${b.lon}`;
      const status = b.is_disabled ? "disabled" : b.is_reserved ? "reserved" : "available";
      const statusCls = b.is_disabled ? "err" : b.is_reserved ? "warn" : "ok";
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="mono">${esc(b.bike_id.slice(0, 12))}${b.bike_id.length > 12 ? "…" : ""}</td>
        <td>${b.vehicle_type_id ? esc(b.vehicle_type_id) : "—"}</td>
        <td class="${statusCls}">${status}</td>
        <td><a href="${mapUrl}" target="_blank">${b.lat.toFixed(5)}, ${b.lon.toFixed(5)}</a></td>
      </tr>`;
    })
    .join("\n");

  const errorsHtml = data.errors.length > 0
    ? `<ul class="error-list">${data.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>`
    : "";

  const centroidHtml = data.centroid
    ? `<a href="https://www.google.com/maps?q=${data.centroid.lat},${data.centroid.lon}" target="_blank">${data.centroid.lat.toFixed(4)}, ${data.centroid.lon.toFixed(4)}</a>`
    : "—";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(data.name)} - Bikeshare System</title>
  <style>${CSS}${STATUS_CSS}${SYSTEM_DETAIL_CSS}</style>
</head>
<body>
  <main>
    <h1>${esc(data.name)}</h1>
    <p class="meta">${esc(data.location)}, ${esc(data.country_code)} · <code>${esc(data.system_id)}</code></p>

    <dl class="info-grid">
      <dt>Website</dt>
      <dd><a href="${esc(data.url)}" target="_blank">${esc(data.url)}</a></dd>
      <dt>GBFS Feed</dt>
      <dd><a href="${esc(data.auto_discovery_url)}" target="_blank">${esc(data.auto_discovery_url)}</a></dd>
      <dt>Last Fetched</dt>
      <dd>${data.fetched_at ? `${esc(data.fetched_at)} (${data.fetched_age})` : "Never"}</dd>
      <dt>Centroid</dt>
      <dd>${centroidHtml}</dd>
    </dl>

    ${errorsHtml}

    <div class="cards">${summaryCards}</div>

    <div class="tabs">
      <button class="tab${hasStations ? " active" : ""}" onclick="showTab('stations')">Stations (${data.station_count})</button>
      <button class="tab${!hasStations && hasFreeBikes ? " active" : ""}" onclick="showTab('bikes')">Free Bikes (${data.free_bike_count})</button>
    </div>

    <div id="stations" class="tab-content${hasStations ? " active" : ""}">
      <input class="search" type="text" placeholder="Filter stations..." oninput="filterTable('stations-table', this.value)">
      <table id="stations-table">
        <thead>
          <tr><th>#</th><th>Name</th><th>Bikes</th><th>Docks</th><th>Capacity</th><th>Location</th></tr>
        </thead>
        <tbody>${stationRows || '<tr><td colspan="6">No stations</td></tr>'}</tbody>
      </table>
      ${data.stations.length > 500 ? `<p class="meta">Showing first 500 of ${data.station_count} stations</p>` : ""}
    </div>

    <div id="bikes" class="tab-content${!hasStations && hasFreeBikes ? " active" : ""}">
      <input class="search" type="text" placeholder="Filter bikes..." oninput="filterTable('bikes-table', this.value)">
      <table id="bikes-table">
        <thead>
          <tr><th>#</th><th>Bike ID</th><th>Type</th><th>Status</th><th>Location</th></tr>
        </thead>
        <tbody>${freeBikeRows || '<tr><td colspan="5">No free bikes</td></tr>'}</tbody>
      </table>
      ${data.free_bikes.length > 500 ? `<p class="meta">Showing first 500 of ${data.free_bike_count} free bikes</p>` : ""}
    </div>

    <p style="margin-top:2rem">
      <a href="/station/${esc(data.system_id)}">JSON API</a> |
      <a href="/systems?format=html">All Systems</a> |
      <a href="/">&larr; Home</a>
    </p>
  </main>
  <script>
    function showTab(id) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      document.getElementById(id).classList.add('active');
      document.querySelector('[onclick="showTab(\\'' + id + '\\')"]').classList.add('active');
    }
    function filterTable(tableId, query) {
      const q = query.toLowerCase();
      const rows = document.getElementById(tableId).getElementsByTagName('tbody')[0].getElementsByTagName('tr');
      for (const r of rows) { r.style.display = r.textContent.toLowerCase().includes(q) ? '' : 'none'; }
    }
  </script>
</body>
</html>`;
}

// ── Tile detail page ─────────────────────────────────────────────────

export interface TileDetailData {
  boxId: string;
  city: string;
  center: { lat: number; lon: number };
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  bbox_area_km2: number;
  cohort: number;
  next_crawl_minute: number;
  has_tile_data: boolean;
  systems: Array<{
    system_id: string;
    name: string;
    location: string;
    country_code: string;
    fetched_at: string | null;
    fetched_age: string | null;
  }>;
  adjacent_tiles: Array<{
    boxId: string;
    city: string;
    center: { lat: number; lon: number };
    distance_km: number;
    systems_count: number;
  }>;
}

export function tileDetailPageHtml(data: TileDetailData): string {
  const summaryCards = [
    card("Systems", data.systems.length),
    card("Area", `${data.bbox_area_km2.toLocaleString()} km\u00B2`),
    card("Cohort", data.cohort >= 0 ? data.cohort : "\u2014"),
    card("Built", data.has_tile_data ? "yes" : "no", data.has_tile_data ? "ok" : "warn"),
  ].join("\n");

  const mapUrl = `https://www.google.com/maps?q=${data.center.lat},${data.center.lon}`;
  const bboxStr = `${data.bbox.minLat.toFixed(4)}\u2013${data.bbox.maxLat.toFixed(4)} lat, ${data.bbox.minLon.toFixed(4)}\u2013${data.bbox.maxLon.toFixed(4)} lon`;

  const systemRows = data.systems
    .map((s, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td><a href="/bikeshare-systems/${esc(s.system_id)}">${esc(s.name)}</a></td>
      <td class="mono">${esc(s.system_id)}</td>
      <td>${esc(s.location)}</td>
      <td>${esc(s.country_code)}</td>
      <td>${s.fetched_age ?? "\u2014"}</td>
    </tr>`)
    .join("\n");

  const adjacentRows = data.adjacent_tiles
    .map((t, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td><a href="/tiles/${esc(t.boxId)}" class="mono">${esc(t.boxId)}</a></td>
      <td>${esc(t.city)}</td>
      <td>${t.center.lat.toFixed(2)}, ${t.center.lon.toFixed(2)}</td>
      <td class="num">${t.distance_km.toFixed(0)}</td>
      <td class="num">${t.systems_count}</td>
    </tr>`)
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(data.city)} \u2014 ${esc(data.boxId)}</title>
  <style>${CSS}${STATUS_CSS}${SYSTEM_DETAIL_CSS}</style>
</head>
<body>
  <main>
    <h1>${esc(data.city)}</h1>
    <p class="meta"><code>${esc(data.boxId)}</code> · ${data.systems.length} systems · cohort ${data.cohort >= 0 ? data.cohort : "\u2014"}</p>

    <dl class="info-grid">
      <dt>Center</dt>
      <dd><a href="${mapUrl}" target="_blank">${data.center.lat.toFixed(4)}, ${data.center.lon.toFixed(4)}</a></dd>
      <dt>Bounding Box</dt>
      <dd>${bboxStr}</dd>
      <dt>Area</dt>
      <dd>${data.bbox_area_km2.toLocaleString()} km\u00B2</dd>
      <dt>Next Crawl</dt>
      <dd>:${String(data.next_crawl_minute).padStart(2, "0")}</dd>
    </dl>

    <div class="cards">${summaryCards}</div>

    <h2>Systems (${data.systems.length})</h2>
    <table>
      <thead>
        <tr><th>#</th><th>Name</th><th>System ID</th><th>Location</th><th>Country</th><th>Age</th></tr>
      </thead>
      <tbody>${systemRows || '<tr><td colspan="6">No systems</td></tr>'}</tbody>
    </table>

    <h2>Adjacent Tiles (${data.adjacent_tiles.length})</h2>
    ${data.adjacent_tiles.length > 0 ? `<table>
      <thead>
        <tr><th>#</th><th>Box ID</th><th>City</th><th>Center</th><th>Dist km</th><th>Systems</th></tr>
      </thead>
      <tbody>${adjacentRows}</tbody>
    </table>` : '<p class="dim">No adjacent tiles within 200 km</p>'}

    <p style="margin-top:2rem">
      <a href="/tiles/${esc(data.boxId)}?format=json">JSON</a> |
      <a href="/tiles/status?format=html">All Tiles</a> |
      <a href="/">&larr; Home</a>
    </p>
  </main>
</body>
</html>`;
}

// ── Error page ──────────────────────────────────────────────────────

export function errorPageHtml(message: string, locale: Locale = "en"): string {
  const s = t(locale);
  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(s.error_title)}</title>
  <style>${CSS}</style>
</head>
<body>
  <main>
    <h1>${esc(s.error_title)}</h1>
    <p>${esc(message)}</p>
    <p><a href="/">&larr; ${esc(s.back)}</a></p>
  </main>
</body>
</html>`;
}
