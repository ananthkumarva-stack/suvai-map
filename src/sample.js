// Invented places, shown only until the first real one is approved.
const s = (id, name, area, city, lat, lng, diet, kind, meals, mealPrice, extra, verdict, dishes) => ({
  id: 'sample-' + id, sample: true, name, area, city, lat, lng, diet, kind, meals, mealPrice,
  cuisine: '', address: '', phone: '', hours: '', website: '', monthly: false, parcel: true, hygiene: [], notes: '', ...extra,
  reviews: [{ verdict, dishes: dishes.map(([name, price, at, note = '']) => ({ name, price, at, note })), video: null }],
})
export const SAMPLE = [
  s(1, 'Example Amma Home Kitchen', 'R.S. Puram', 'Coimbatore', 11.0089, 76.9497, 'veg', 'home', ['lunch', 'dinner'], 70,
    { monthly: true, hours: 'Lunch 12 to 2:30, dinner 7 to 9', hygiene: ['clean-kitchen', 'fresh-daily', 'safe-water'], notes: 'Cooked in the family kitchen. Order dinner by 5 pm.' },
    'Tastes like home. Rice, sambar, rasam, two poriyals and curd, refilled without asking.', [['Full meals', 70, 60], ['Keerai kootu', null, 140, 'Changes daily']]),
  s(2, 'Example Workers Mess', 'Gandhipuram', 'Coimbatore', 11.0176, 76.9674, 'both', 'mess', ['breakfast', 'lunch', 'dinner'], 90,
    { monthly: true, hours: '7 am to 10 pm', hygiene: ['covered-food', 'clean-serving'], notes: 'Monthly card for three meals a day.' },
    'Simple, filling meals on a leaf. Popular with students and shop staff.', [['Veg meals', 80, 45], ['Fish curry meals', 120, 200]]),
  s(3, 'Example Idli Kadai', 'Simmakkal', 'Madurai', 9.9252, 78.1198, 'veg', 'tiffin', ['breakfast', 'dinner'], 40,
    { hours: '6 to 10 am, 6 to 10 pm', hygiene: ['fresh-daily', 'safe-water'] },
    'Soft idlis with three chutneys, ground fresh every morning.', [['Idli (4)', 30, 50], ['Pongal', 40, 130]]),
  s(4, 'Example Tiffin Cart', 'Mylapore', 'Chennai', 13.0339, 80.2697, 'veg', 'stall', ['breakfast'], 35,
    { hours: '6:30 to 9:30 am', hygiene: ['covered-food'] },
    'A cart outside the temple. Gone by half past nine.', [['Dosa', 25, 40], ['Vadai', 10, 90]]),
  s(5, 'Example Paati Kitchen', 'Begampur', 'Dindigul', 10.3624, 77.9695, 'nonveg', 'home', ['lunch'], 100,
    { monthly: false, hygiene: ['clean-kitchen', 'clean-serving'], notes: 'Sunday mutton lunch only, call a day ahead.' },
    'A grandmother cooks for twenty people a day. Little oil, lots of pepper.', [['Mutton kulambu meals', 100, 88], ['Egg poriyal', 20, 240]]),
  s(6, 'Example Office Canteen', 'Karaikudi', 'Karaikudi', 10.0735, 78.7732, 'veg', 'canteen', ['breakfast', 'lunch'], 50,
    { hygiene: ['safe-water', 'covered-food'] },
    'Open to everyone. Cheap, clean and on time.', [['Mini meals', 50, 110], ['Curd rice', 30, 275]]),
]
