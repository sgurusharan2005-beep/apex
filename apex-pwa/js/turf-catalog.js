/**
 * APEX partner venue catalogue (pure data, no imports).
 * Shared by the player app (services/turfs.js) and the admin console.
 * Moves to the `turfs` table once booking is wired to the backend.
 */

export const TURFS = [
  {
    id: 'turf-adyar-smash',
    name: 'Smash Arena',
    area: 'Adyar',
    sports: ['badminton', 'tabletennis'],
    pricePerHour: 350,
    courts: 4,
    rating: 4.7,
    surface: 'Wooden indoor courts',
    amenities: ['AC', 'Parking', 'Racket rental', 'Showers']
  },
  {
    id: 'turf-guindy-ace',
    name: 'Ace Tennis Centre',
    area: 'Guindy',
    sports: ['tennis'],
    pricePerHour: 600,
    courts: 3,
    rating: 4.6,
    surface: 'Synthetic hard court',
    amenities: ['Floodlights', 'Parking', 'Ball machine']
  },
  {
    id: 'turf-velachery-paddle',
    name: 'Paddle Hub',
    area: 'Velachery',
    sports: ['pickleball', 'tennis'],
    pricePerHour: 450,
    courts: 3,
    rating: 4.5,
    surface: 'Cushioned acrylic',
    amenities: ['Floodlights', 'Paddle rental', 'Cafe']
  },
  {
    id: 'turf-annanagar-wall',
    name: 'Strike & Spare Bowling Lounge',
    area: 'Anna Nagar',
    sports: ['bowling'],
    pricePerHour: 400,
    courts: 4,
    rating: 4.8,
    surface: 'Hardwood 10-pin bowling lanes',
    amenities: ['AC', 'Shoe rental', 'Cafe']
  },
  {
    id: 'turf-tnagar-spin',
    name: 'Spin Point TT Academy',
    area: 'T. Nagar',
    sports: ['tabletennis'],
    pricePerHour: 200,
    courts: 6,
    rating: 4.4,
    surface: 'ITTF tables, sprung floor',
    amenities: ['AC', 'Bat rental', 'Coaching']
  },
  {
    id: 'turf-adyar-cue',
    name: 'Cue Masters Lounge',
    area: 'Adyar',
    sports: ['snooker'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.6,
    surface: 'Full-size snooker tables',
    amenities: ['AC', 'Cafe', 'Parking']
  },
  {
    id: 'turf-omr-multisport',
    name: 'OMR Multi-Sport Dome',
    area: 'OMR',
    sports: ['badminton', 'bowling', 'pickleball'],
    pricePerHour: 380,
    courts: 6,
    rating: 4.5,
    surface: 'Indoor dome, mixed courts',
    amenities: ['AC', 'Parking', 'Showers', 'Cafe']
  },
  {
    id: 'turf-guindy-shuttle',
    name: 'Shuttle Republic',
    area: 'Guindy',
    sports: ['badminton'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.3,
    surface: 'Synthetic mat courts',
    amenities: ['Parking', 'Shuttle sales']
  }
];

/**
 * Sample venues in more areas. Demo mode only: they are not in the live
 * database, so the player app never shows them in cloud mode.
 */
export const MORE_TURFS = [
  { id: 'turf-porur-rally', name: 'Rally Yard', area: 'Porur', address: '14 Mount Poonamallee Rd, Porur, Chennai', city: 'Chennai', pinCode: '600116', sports: ['badminton', 'tennis'], pricePerHour: 280, courts: 4, rating: 4.3, surface: 'Synthetic courts', amenities: ['Parking', 'Drinking water'] },
  { id: 'turf-tambaram-baseline', name: 'Baseline Courts', area: 'Tambaram', address: '5 GST Road, West Tambaram, Chennai', city: 'Chennai', pinCode: '600045', sports: ['tennis', 'pickleball'], pricePerHour: 520, courts: 3, rating: 4.4, surface: 'Acrylic hard court', amenities: ['Floodlights', 'Parking'] },
  { id: 'turf-mylapore-paddle', name: 'Mylapore Paddle Club', area: 'Mylapore', address: '22 Luz Church Rd, Mylapore, Chennai', city: 'Chennai', pinCode: '600004', sports: ['tabletennis', 'snooker'], pricePerHour: 220, courts: 6, rating: 4.2, surface: 'Indoor tables', amenities: ['AC', 'Cafe'] },
  { id: 'turf-nungambakkam-lanes', name: 'Nungambakkam Lanes', area: 'Nungambakkam', address: '3 Khader Nawaz Khan Rd, Nungambakkam, Chennai', city: 'Chennai', pinCode: '600006', sports: ['bowling', 'snooker'], pricePerHour: 650, courts: 4, rating: 4.6, surface: '10-pin lanes', amenities: ['AC', 'Shoe rental', 'Cafe'] }
];
