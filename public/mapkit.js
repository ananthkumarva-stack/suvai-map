// One small map interface over Google Maps (when GOOGLE_MAPS_API_KEY is set) or Leaflet with OpenStreetMap.
// Points are [lat, lng]. Pins are elements we build; nothing from outside is parsed as HTML.
let config
export const mapConfig = () => (config ||= fetch('/api/config').then((r) => r.json()).catch(() => ({})))

export async function makeMap(el, { center, zoom, businesses = false }) {
  const c = await mapConfig()
  // Google calls gm_authFailure when the key is wrong, not allowed on this address, or billing is off.
  // Then this browser tab uses OpenStreetMap instead of a broken map.
  window.gm_authFailure = () => { if (!sessionStorage.getItem('suvai-osm')) { sessionStorage.setItem('suvai-osm', '1'); location.reload() } }
  if (c.googleMapsKey && !sessionStorage.getItem('suvai-osm')) {
    try { return await googleMap(el, c, center, zoom, businesses) } catch (e) { console.warn('Google Maps did not load, using OpenStreetMap', e) }
  }
  return leafletMap(el, center, zoom)
}

function leafletMap(el, center, zoom) {
  const map = L.map(el, { zoomControl: false }).setView(center, zoom)
  L.control.zoom({ position: 'topright' }).addTo(map)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map)
  return {
    kind: 'osm',
    setView: (p, z) => map.setView(p, z ?? map.getZoom()),
    getZoom: () => map.getZoom(),
    fit: (points, maxZoom) => map.fitBounds(L.latLngBounds(points).pad(0.15), { maxZoom }),
    onClick: (cb) => map.on('click', (e) => cb(e.latlng.lat, e.latlng.lng, null)),
    pin(p, { el, title, onClick, draggable, onDragEnd }) {
      const m = L.marker(p, { icon: L.divIcon({ className: 'pin-wrap', iconSize: [24, 24], html: el }), title, alt: title, riseOnHover: true, draggable })
      if (onClick) m.on('click', onClick)
      if (onDragEnd) m.on('dragend', () => { const q = m.getLatLng(); onDragEnd(q.lat, q.lng) })
      m.addTo(map)
      return { remove: () => m.remove(), move: (q) => m.setLatLng(q) }
    },
    line(points, { color }) {
      const all = [L.polyline(points, { color: '#fff', weight: 9, interactive: false }), L.polyline(points, { color, weight: 5, interactive: false })]
      all.forEach((l) => l.addTo(map))
      return { remove: () => all.forEach((l) => l.remove()) }
    },
  }
}

let loading
function loadGoogle(c) {
  // Google's own loader: the callback runs once the script is ready.
  return (loading ||= new Promise((resolve, reject) => {
    window.__suvaiGoogleReady = () => resolve(window.google)
    const s = document.createElement('script')
    s.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key: c.googleMapsKey, v: 'weekly', loading: 'async', libraries: 'marker,places', language: 'en', region: 'IN', callback: '__suvaiGoogleReady' })}`
    s.async = true
    s.onerror = () => reject(new Error('Could not load Google Maps'))
    document.head.append(s)
    setTimeout(() => reject(new Error('Google Maps took too long')), 15000)
  }))
}

async function googleMap(el, c, [lat, lng], zoom, businesses) {
  const g = (await loadGoogle(c)).maps
  const { AdvancedMarkerElement } = await g.importLibrary('marker')
  el.classList.add('gm')
  const map = new g.Map(el, {
    center: { lat, lng }, zoom, mapId: c.googleMapId || 'DEMO_MAP_ID', clickableIcons: businesses,
    mapTypeControl: false, streetViewControl: false, fullscreenControl: false, zoomControlOptions: { position: g.ControlPosition.RIGHT_TOP },
  })
  const at = (pos) => (typeof pos.lat === 'function' ? [pos.lat(), pos.lng()] : [pos.lat, pos.lng])
  return {
    kind: 'google', google: g, map,
    setView: ([a, b], z) => { map.panTo({ lat: a, lng: b }); if (z != null) map.setZoom(z) },
    getZoom: () => map.getZoom(),
    fit(points, maxZoom) {
      const b = new g.LatLngBounds()
      points.forEach(([a, o]) => b.extend({ lat: a, lng: o }))
      map.fitBounds(b, 48)
      g.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > maxZoom) map.setZoom(maxZoom) })
    },
    // Clicking a business icon gives its place ID too. The info window is not opened: the click places our pin.
    onClick: (cb) => map.addListener('click', (e) => { if (e.placeId) e.stop?.(); if (e.latLng) cb(e.latLng.lat(), e.latLng.lng(), e.placeId || null) }),
    pin([a, b], { el, title, onClick, draggable, onDragEnd }) {
      const m = new AdvancedMarkerElement({ map, position: { lat: a, lng: b }, content: el, title, gmpDraggable: Boolean(draggable), gmpClickable: Boolean(onClick) })
      if (onClick) m.addEventListener('gmp-click', onClick)
      if (onDragEnd) m.addListener('dragend', () => onDragEnd(...at(m.position)))
      return { remove: () => { m.map = null }, move: ([x, y]) => { m.position = { lat: x, lng: y } } }
    },
    line(points, { color }) {
      const path = points.map(([a, b]) => ({ lat: a, lng: b }))
      const all = [['#fff', 9], [color, 5]].map(([strokeColor, strokeWeight]) => new g.Polyline({ map, path, strokeColor, strokeWeight, clickable: false }))
      return { remove: () => all.forEach((l) => l.setMap(null)) }
    },
  }
}

// Business search on Google (Places API, New). Returns [{ label, placeId }]; empty when Google is not in use.
export async function searchBusinesses(map, text) {
  if (map.kind !== 'google') return null
  const { AutocompleteSuggestion, AutocompleteSessionToken } = await map.google.importLibrary('places')
  const sessionToken = new AutocompleteSessionToken()
  const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: text, includedRegionCodes: ['in'], sessionToken,
    locationBias: { center: { lat: 10.8, lng: 78.6 }, radius: 50000 } })
  return suggestions.filter((s) => s.placePrediction).slice(0, 6).map(({ placePrediction: p }) => ({
    label: p.text.toString(), placeId: p.placeId,
    // Only the location is asked for: the cheapest kind of lookup. It moves the view; the person places the pin.
    async locate() { const place = p.toPlace(); await place.fetchFields({ fields: ['location'] }); return [place.location.lat(), place.location.lng()] },
  }))
}
