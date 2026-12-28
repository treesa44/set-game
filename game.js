// game.js - pure game logic, no networking
const CATEGORIES = {
  animals:  ["Cow","Dog","Cat","Horse","Goat","Lion","Tiger","Sheep","Deer","Fox","Bear","Zebra"],
  birds:    ["Crow","Parrot","Eagle","Owl","Sparrow","Peacock","Duck","Hen","Penguin","Flamingo","Swan","Dove"],
  flowers:  ["Rose","Lotus","Jasmine","Lily","Tulip","Orchid","Daisy","Sunflower","Marigold","Hibiscus","Lavender","Cherry Blossom"],
  cars:     ["Sedan","Taxi","SUV","Race Car","Police Car","Ambulance","Fire Truck","Pickup","Truck","Tractor","Bus","Scooter"],
  fruits:   ["Apple","Mango","Banana","Grape","Orange","Pineapple","Strawberry","Cherry","Peach","Lemon","Watermelon","Pear"],
  actors:   ["Mohanlal","Mammootty","Shah Rukh Khan","Rajinikanth","Vijay","Prabhas","Allu Arjun","Fahadh Faasil","Dulquer Salmaan","Amitabh Bachchan","Tom Cruise","Brad Pitt"],
  singers:  ["Arijit Singh","Shreya Ghoshal","K. S. Chithra","K. J. Yesudas","Sid Sriram","A. R. Rahman","Neha Kakkar","Taylor Swift","Ed Sheeran","Adele","Justin Bieber","Billie Eilish"],
};
const MAX_PLAYERS = 12;

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const isSet = hand => hand.length === 4 && hand.every(c => c === hand[0]);

// N players -> N names x 4 copies, shuffled, 4 cards each.
// Re-deals if anybody is dealt a ready-made Set.
function newRound(players, category) {
  const names = shuffle([...CATEGORIES[category]]).slice(0, players.length);
  let hands;
  do {
    const deck = shuffle(names.flatMap(n => Array(4).fill(n)));
    hands = Object.fromEntries(players.map((p, i) => [p, deck.slice(i * 4, i * 4 + 4)]));
  } while (Object.values(hands).some(isSet));
  return { hands, picks: {}, passRounds: 0, callOrder: [], status: "playing" };
}

// A player chooses which card (index) to pass. Nothing moves yet.
function pickCard(round, order, player, index) {
  if (round.status !== "playing" || round.picks[player] !== undefined) return false;
  if (!Number.isInteger(index) || index < 0 || index > 3) return false;
  round.picks[player] = index;
  return true;
}

const allPicked = (round, order) => order.every(p => round.picks[p] !== undefined);

// Everybody has chosen: all cards move to the next player at the same time.
function applyPass(round, order) {
  const passed = order.map(p => round.hands[p].splice(round.picks[p], 1)[0]);
  order.forEach((p, i) => round.hands[order[(i + 1) % order.length]].push(passed[i]));
  round.picks = {};
  round.passRounds++;
}

// First caller needs a real Set (and one full pass done).
// After that, the others just press "me too" and arrival order counts.
function callSet(round, player) {
  if (round.passRounds < 1) return { ok: false, reason: "You can call Set only after one full pass round." };
  if (round.callOrder.includes(player)) return { ok: false };
  if (round.callOrder.length === 0) {
    if (!isSet(round.hands[player])) return { ok: false, reason: "Your 4 cards are not the same." };
    round.status = "calling";
  } else if (round.status !== "calling") return { ok: false };
  round.callOrder.push(player);
  return { ok: true };
}

// 1st caller = 10 x N, next 10 less ... Players who never call get 10.
function scoreRound(round, order) {
  const n = order.length, scores = {};
  order.forEach(p => { scores[p] = 10; });
  round.callOrder.forEach((p, i) => { scores[p] = Math.max(10, (n - i) * 10); });
  return scores;
}

// totals: [{id, name, total}] -> sorted with places (ties share a place)
function finalRanking(rows) {
  const sorted = [...rows].sort((a, b) => b.total - a.total);
  let place = 0, last = null;
  return sorted.map((r, i) => {
    if (r.total !== last) { place = i + 1; last = r.total; }
    return { place, name: r.name, total: r.total };
  });
}


// Computer player: keep the name it holds most of (random among ties), pass a different card.
function botChoice(hand) {
  const cnt = {};
  hand.forEach(c => { cnt[c] = (cnt[c] || 0) + 1; });
  const best = Math.max(...Object.values(cnt));
  const keepers = Object.keys(cnt).filter(k => cnt[k] === best);
  const keep = keepers[Math.floor(Math.random() * keepers.length)];
  const idx = hand.map((c, i) => i).filter(i => hand[i] !== keep);
  return idx.length ? idx[Math.floor(Math.random() * idx.length)] : 0;
}

module.exports = { botChoice, allPicked, applyPass, CATEGORIES, MAX_PLAYERS, newRound, pickCard, callSet, scoreRound, finalRanking, isSet };
