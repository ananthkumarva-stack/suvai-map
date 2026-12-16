// Invented places, shown only until the first real one is approved.
const s = (id, name, area, city, lat, lng, diet, cuisine, verdict, dishes) => ({
  id: 'sample-' + id, sample: true, name, area, city, lat, lng, diet, cuisine, address: '', phone: '', hours: '', website: '',
  reviews: [{ verdict, dishes: dishes.map(([name, price, at, note = '']) => ({ name, price, at, note })), video: null }],
})
export const SAMPLE = [
  s(1, 'Example Tiffin Room', 'R.S. Puram', 'Coimbatore', 11.0089, 76.9497, 'veg', 'Tiffin', 'Crisp dosas and a short menu. Go before nine.', [['Ghee roast', 110, 95, 'Best of the visit'], ['Pongal', 70, 180], ['Filter coffee', 35, 260]]),
  s(2, 'Example Mess', 'Gandhipuram', 'Coimbatore', 11.0176, 76.9674, 'nonveg', 'Mess meals', 'Generous meals on a leaf, with strong pepper in everything.', [['Meals', 160, 60], ['Pallipalayam chicken', 190, 210, 'Coconut slivers'], ['Nattu kozhi rasam', 60, 330]]),
  s(3, 'Example Parotta Stall', 'Simmakkal', 'Madurai', 9.9252, 78.1198, 'nonveg', 'Street food', 'Loud, quick and good. Evenings only.', [['Bun parotta', 40, 75], ['Mutton chukka', 220, 190], ['Kari dosai', 180, 300, 'Three layers']]),
  s(4, 'Example Coffee Bar', 'Mylapore', 'Chennai', 13.0339, 80.2697, 'veg', 'Coffee and snacks', 'Standing room only. The vadai sells out first.', [['Keerai vadai', 25, 50], ['Filter coffee', 30, 120]]),
  s(5, 'Example Biryani House', 'Begampur', 'Dindigul', 10.3624, 77.9695, 'nonveg', 'Biryani', 'Short grain rice, soft mutton, very little oil.', [['Mutton biryani', 280, 88], ['Dalcha', null, 240, 'Comes with the biryani']]),
  s(6, 'Example Chettinad Kitchen', 'Karaikudi', 'Karaikudi', 10.0735, 78.7732, 'both', 'Chettinad', 'Order the vegetables too. They are as careful as the meat.', [['Vellai paniyaram', 80, 110], ['Nandu masala', 340, 275]]),
]
