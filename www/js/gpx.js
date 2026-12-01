/**
 * Standard GPX 1.1 Track Exporter for SkiPulse
 * Allows exporting any recorded ski/snowboard run (coordinates, altitude, speed, time)
 * to open in Apple Files, Strava, Google Earth, or Organic Maps.
 */

export function buildGpxXml(points, summary = {}) {
  const nowIso = new Date().toISOString();
  const title = `SkiPulse Run ${summary.date || nowIso.slice(0, 10)} (MAX ${summary.maxKmh || '0.00'} km/h)`;

  const trkpts = points
    .map((p) => {
      const iso = new Date(p.timestamp).toISOString();
      const spdMs = (p.speedKmh / 3.6).toFixed(2);
      return `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">
        <ele>${p.altitude.toFixed(2)}</ele>
        <time>${iso}</time>
        <extensions><speed>${spdMs}</speed></extensions>
      </trkpt>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="SkiPulse iOS" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(title)}</name>
    <time>${nowIso}</time>
  </metadata>
  <trk>
    <name>${escapeXml(title)}</name>
    <type>snow_skiing</type>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function triggerGpxDownload(points, summary = {}) {
  if (!points || points.length < 2) return false;
  const xml = buildGpxXml(points, summary);
  const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  a.href = url;
  a.download = `SkiPulse-${stamp}.gpx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return true;
}
