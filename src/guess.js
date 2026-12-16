// Free, key-less first guess from a video's title and description. Only a draft: a person checks it on the desk.
import { cleanPlace } from './clean.js'
import { isMapsLink } from './gmaps.js'

// Towns are matched in English and Tamil. Tamil forms are word stems, so "கும்பகோணத்தில்" matches.
const TOWNS = [
  ['Chennai', 'சென்னை'], ['Coimbatore', 'கோவை', 'கோயம்புத்தூர்'], ['Madurai', 'மதுரை'], ['Tiruchirappalli', 'திருச்சி', 'Trichy'],
  ['Salem', 'சேலம்'], ['Tirunelveli', 'திருநெல்வேலி', 'நெல்லை'], ['Tiruppur', 'திருப்பூர்'], ['Erode', 'ஈரோடு'], ['Vellore', 'வேலூர்'],
  ['Thoothukudi', 'தூத்துக்குடி', 'Tuticorin'], ['Thanjavur', 'தஞ்சாவூர்', 'தஞ்சை'], ['Kumbakonam', 'கும்பகோண'], ['Dindigul', 'திண்டுக்கல்'],
  ['Karaikudi', 'காரைக்குடி'], ['Nagercoil', 'நாகர்கோவில்'], ['Kanchipuram', 'காஞ்சிபுர', 'காஞ்சி'], ['Kancheepuram'], ['Pollachi', 'பொள்ளாச்சி'],
  ['Karur', 'கரூர்'], ['Namakkal', 'நாமக்கல்'], ['Pudukkottai', 'புதுக்கோட்டை'], ['Sivakasi', 'சிவகாசி'], ['Rajapalayam', 'ராஜபாளைய'],
  ['Virudhunagar', 'விருதுநகர்'], ['Ramanathapuram', 'ராமநாதபுர'], ['Rameswaram', 'ராமேஸ்வர'], ['Nagapattinam', 'நாகப்பட்டின'],
  ['Mayiladuthurai', 'மயிலாடுதுறை'], ['Chidambaram', 'சிதம்பர'], ['Cuddalore', 'கடலூர்'], ['Villupuram', 'விழுப்புர'],
  ['Tiruvannamalai', 'திருவண்ணாமலை'], ['Krishnagiri', 'கிருஷ்ணகிரி'], ['Hosur', 'ஓசூர்'], ['Dharmapuri', 'தர்மபுரி'],
  ['Ooty', 'ஊட்டி', 'Udhagamandalam'], ['Kodaikanal', 'கொடைக்கான'], ['Theni', 'தேனி'], ['Palani', 'பழனி'], ['Tenkasi', 'தென்காசி'],
  ['Kovilpatti', 'கோவில்பட்டி'], ['Ambur', 'ஆம்பூர்'], ['Arcot', 'ஆற்காடு'], ['Mettupalayam', 'மேட்டுப்பாளைய'], ['Gobichettipalayam', 'கோபி'],
  ['Puducherry', 'புதுச்சேரி', 'Pondicherry', 'பாண்டிச்சேரி'], ['Madukkarai', 'மதுக்கரை'], ['Srirangam', 'ஸ்ரீரங்க'], ['Chettinad', 'செட்டிநாடு'],
]

const has = (s, words) => words.some((w) => (/^[a-z ]+$/i.test(w) ? new RegExp(`\\b${w}`, 'i').test(s) : s.includes(w)))
// "Address: 12, Big Street" or "முகவரி - ..." on one line.
const labelled = (lines, labels) => {
  for (const l of lines) {
    const m = l.match(new RegExp(`^\\W*(?:${labels})\\s*[:：\\-–]+\\s*(.+)$`, 'i'))
    if (m && m[1].trim().length > 2) return m[1].trim()
  }
  return ''
}

export function guess(v) {
  const title = v.title || '', desc = v.description || '', all = `${title}\n${desc}`
  const lines = desc.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const town = TOWNS.find((t) => has(all, t))
  const phone = all.match(/(?:\+91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/)?.[0] || all.match(/(?<!\d)0\d{2,4}[\s-]\d{6,8}(?!\d)/)?.[0] || ''
  const nonveg = has(all, ['chicken', 'mutton', 'fish', 'prawn', 'non veg', 'nonveg', 'biryani', 'egg', 'அசைவ', 'சிக்கன்', 'மட்டன்', 'மீன்', 'கறி', 'பிரியாணி', 'முட்டை'])
  const veg = has(all, ['pure veg', 'vegetarian', 'சைவ'])
  const breakfast = has(all, ['idli', 'idly', 'dosa', 'pongal', 'tiffin', 'breakfast', 'இட்லி', 'தோசை', 'பொங்கல்', 'டிபன்', 'காலை'])
  const lunch = has(all, ['meals', 'lunch', 'சாப்பாடு', 'மதிய', 'சாதம்'])
  const dinner = has(all, ['dinner', 'parotta', 'night', 'இரவு', 'பரோட்டா', 'புரோட்டா'])
  const kind = has(all, ['home', 'veetu', 'amma', 'பாட்டி', 'வீட்டு', 'அம்மா', 'கைமணம்']) ? 'home'
    : has(all, ['mess', 'மெஸ்']) ? 'mess'
      : has(all, ['cart', 'roadside', 'stall', 'தள்ளுவண்டி', 'ரோட்டுக்கடை', 'சாலையோர']) ? 'stall'
        : has(all, ['canteen', 'கேண்டீன்']) ? 'canteen'
          : breakfast ? 'tiffin' : 'other'
  const price = labelled(lines, 'price|rate|meals price|விலை').match(/\d+/)?.[0]
  const place = cleanPlace({
    name: labelled(lines, 'shop name|hotel name|restaurant|name|கடை(?: பெயர்)?|உணவகம்|பெயர்'),
    address: labelled(lines, 'address|addr|location|முகவரி|இடம்'),
    hours: labelled(lines, 'timings?|time|hours|working hours|நேரம்'),
    city: town?.[0] || '', phone, kind, mealPrice: price,
    diet: nonveg && !veg ? 'nonveg' : veg && !nonveg ? 'veg' : nonveg && veg ? 'both' : 'unknown',
    meals: [breakfast && 'breakfast', lunch && 'lunch', dinner && 'dinner'].filter(Boolean),
  })
  const mapLink = all.match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps)\S*/)?.[0] || ''
  if (isMapsLink(mapLink)) place.mapsUrl = mapLink
  const found = [place.name && 'name', place.address && 'address', place.city && 'town', place.phone && 'phone', place.hours && 'hours', mapLink && 'map link'].filter(Boolean)
  return { ...place, dishes: [], verdict: '', guessed: true, mapLink, evidence: found.length ? `Read from the title and description: ${found.join(', ')}. Check each one.` : '' }
}
