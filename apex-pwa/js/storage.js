// Tiny localStorage wrapper. Swap for IndexedDB / a backend when you outgrow it.
const KEY = 'apex.state.v1';

const defaults = () => ({
  profile: null, // { name, sport, skill, place, time, rating }
  history: [] // { opponent, sport, result: 'win'|'loss', delta, rating, at }
});

export function load() {
  try {
    return { ...defaults(), ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return defaults();
  }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked: app still works for this session */
  }
}

export function reset() {
  localStorage.removeItem(KEY);
}
