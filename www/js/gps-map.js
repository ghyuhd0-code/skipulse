/**
 * Live Real-World GPS Map Module (Leaflet + Street/Topo & Satellite + Colored Ski Track)
 *
 * - Displays real world map, Street / Satellite toggle, "Locate Me" button,
 *   and color-coded ski trajectory (White = flat, Red = uphill, Blue = downhill) + MAX pins.
 * - Supports 2-point along-track Distance Measurement ("Посчитать расстояние"):
 *   clicking on the map snaps Point А and Point Б to the nearest points on the drawn route
 *   and highlights the measured segment in gold!
 */

const TRACK_COLORS = {
  flat: '#FFFFFF',
  uphill: '#FF3B30',
  downhill: '#007AFF',
};

export class LiveGpsMap {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.onPickPoint = options.onPickPoint || null;

    this.map = null;
    this.baseLayers = {};
    this.currentStyle = 'street';
    this.trackGroup = null;
    this.measureGroup = null;
    this.userMarker = null;
    this.accuracyCircle = null;
    this.hasAutoCentered = false;
    this.lastKnownLatLon = null;

    this.currentPoints = [];
    this.measure = { active: false, idxA: null, idxB: null };

    this._initIfLeafletReady();
  }

  _initIfLeafletReady() {
    if (this.map || typeof window === 'undefined' || !window.L || !this.container) return;
    const L = window.L;

    this.map = L.map(this.container, {
      zoomControl: false,
      attributionControl: false,
    }).setView([43.6712, 40.3125], 14);

    this.baseLayers.street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    });

    this.baseLayers.satellite = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }
    );

    this.baseLayers.street.addTo(this.map);
    this.trackGroup = L.layerGroup().addTo(this.map);
    this.measureGroup = L.layerGroup().addTo(this.map);

    this.map.on('click', (e) => {
      if (!this.measure.active || this.currentPoints.length < 2) return;
      const picked = this._findNearestLatLonIndex(e.latlng.lat, e.latlng.lng);
      if (picked !== null && this.onPickPoint) {
        this.onPickPoint(picked);
      }
    });
  }

  _findNearestLatLonIndex(lat, lon) {
    if (!this.currentPoints || this.currentPoints.length < 2) return null;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < this.currentPoints.length; i++) {
      const p = this.currentPoints[i];
      const dy = p.lat - lat;
      const dx = (p.lon - lon) * cosLat;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  setMeasureState(state) {
    this._initIfLeafletReady();
    this.measure = {
      active: Boolean(state?.active),
      idxA: Number.isInteger(state?.idxA) ? state.idxA : null,
      idxB: Number.isInteger(state?.idxB) ? state.idxB : null,
    };
    if (this.container) {
      this.container.classList.toggle('measuring-cursor', this.measure.active);
    }
    this._renderMeasureOverlay();
  }

  invalidateSize() {
    this._initIfLeafletReady();
    if (this.map) {
      setTimeout(() => this.map.invalidateSize(), 60);
    }
  }

  setMapStyle(style) {
    this._initIfLeafletReady();
    if (!this.map) return;
    const target = style === 'satellite' ? 'satellite' : 'street';
    if (target === this.currentStyle) return;

    if (this.baseLayers[this.currentStyle]) {
      this.map.removeLayer(this.baseLayers[this.currentStyle]);
    }
    if (this.baseLayers[target]) {
      this.baseLayers[target].addTo(this.map);
    }
    this.currentStyle = target;
  }

  updateLivePosition(lat, lon, accuracyM = 12, centerNow = false) {
    this._initIfLeafletReady();
    if (!this.map || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const L = window.L;
    this.lastKnownLatLon = [lat, lon];

    if (!this.accuracyCircle) {
      this.accuracyCircle = L.circle([lat, lon], {
        radius: Math.max(5, accuracyM || 10),
        color: '#0EA5E9',
        fillColor: '#38BDF8',
        fillOpacity: 0.18,
        weight: 1,
        interactive: false,
      }).addTo(this.map);
    } else {
      this.accuracyCircle.setLatLng([lat, lon]);
      this.accuracyCircle.setRadius(Math.max(5, accuracyM || 10));
    }

    if (!this.userMarker) {
      const icon = L.divIcon({
        className: 'gps-live-dot-wrap',
        html: '<div class="gps-live-pulse"></div><div class="gps-live-dot"></div>',
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      this.userMarker = L.marker([lat, lon], { icon, interactive: false }).addTo(this.map);
    } else {
      this.userMarker.setLatLng([lat, lon]);
    }

    if (centerNow || !this.hasAutoCentered) {
      this.hasAutoCentered = true;
      this.map.setView([lat, lon], Math.max(this.map.getZoom(), 15), { animate: true });
    }
  }

  locateUserNow(onStatus) {
    this._initIfLeafletReady();
    if (this.lastKnownLatLon && this.map) {
      this.map.setView(this.lastKnownLatLon, 16, { animate: true });
    }
    if (!('geolocation' in navigator)) {
      if (onStatus) onStatus('Геолокация недоступна');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.updateLivePosition(
          pos.coords.latitude,
          pos.coords.longitude,
          pos.coords.accuracy || 10,
          true
        );
        if (onStatus) onStatus('Ваше местоположение найдено');
      },
      () => {
        if (onStatus) onStatus('Разрешите доступ к геопозиции, чтобы видеть себя на карте');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  setTrackData(points, descents, showPeaks = true) {
    this.currentPoints = points || [];
    this._initIfLeafletReady();
    if (!this.map || !this.trackGroup) return;
    const L = window.L;

    this.trackGroup.clearLayers();
    if (!points || points.length === 0) {
      this._renderMeasureOverlay();
      return;
    }

    const lastPt = points[points.length - 1];
    this.updateLivePosition(lastPt.lat, lastPt.lon, lastPt.accuracy || 8, false);

    if (points.length < 2) return;

    const allLatLngs = points.map((p) => [p.lat, p.lon]);
    L.polyline(allLatLngs, {
      color: 'rgba(11, 20, 38, 0.65)',
      weight: 6.5,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(this.trackGroup);

    let i = 0;
    while (i < points.length - 1) {
      const terrain = points[i + 1].terrain;
      let j = i + 1;
      while (j < points.length - 1 && points[j + 1].terrain === terrain) {
        j++;
      }
      const segCoords = [];
      for (let k = i; k <= j; k++) {
        segCoords.push([points[k].lat, points[k].lon]);
      }
      L.polyline(segCoords, {
        color: TRACK_COLORS[terrain] || '#FFFFFF',
        weight: 3.8,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(this.trackGroup);

      i = j;
    }

    if (showPeaks && !this.measure.active && descents && descents.length > 0) {
      for (const d of descents) {
        if (!d.maxPoint) continue;
        const isGlobal = d.isGlobalMax;
        const label = `${isGlobal ? '★ ' : '#' + d.id + ' '}${d.maxSpeedKmh.toFixed(1)}`;
        const pin = L.divIcon({
          className: 'gps-peak-pin',
          html: `<span class="gps-peak-pill ${isGlobal ? 'gold' : ''}">${label}</span>`,
          iconSize: [64, 22],
          iconAnchor: [32, 24],
        });
        L.marker([d.maxPoint.lat, d.maxPoint.lon], { icon: pin, interactive: false }).addTo(this.trackGroup);
      }
    }

    this._renderMeasureOverlay();
  }

  _renderMeasureOverlay() {
    if (!this.map || !this.measureGroup) return;
    const L = window.L;
    this.measureGroup.clearLayers();

    const pts = this.currentPoints;
    const { idxA, idxB } = this.measure;
    if (!pts || pts.length < 2) return;

    if (
      idxA !== null &&
      idxB !== null &&
      idxA >= 0 &&
      idxB >= 0 &&
      idxA < pts.length &&
      idxB < pts.length &&
      idxA !== idxB
    ) {
      const lo = Math.min(idxA, idxB);
      const hi = Math.max(idxA, idxB);
      const coords = pts.slice(lo, hi + 1).map((p) => [p.lat, p.lon]);

      L.polyline(coords, {
        color: 'rgba(250, 204, 21, 0.45)',
        weight: 12,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(this.measureGroup);

      L.polyline(coords, {
        color: '#FACC15',
        weight: 5,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(this.measureGroup);
    }

    const addPin = (idx, letter, cls) => {
      if (idx === null || idx < 0 || idx >= pts.length) return;
      const p = pts[idx];
      const icon = L.divIcon({
        className: 'gps-measure-pin-wrap',
        html: `<span class="gps-measure-pin ${cls}">${letter}</span>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      L.marker([p.lat, p.lon], { icon, interactive: false }).addTo(this.measureGroup);
    };

    addPin(idxA, 'А', 'pin-a');
    addPin(idxB, 'Б', 'pin-b');
  }

  fitTrackBounds(points) {
    this._initIfLeafletReady();
    if (!this.map || !points || points.length < 2) return;
    const L = window.L;
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lon]));
    this.map.fitBounds(bounds, { padding: [28, 28] });
  }
}
