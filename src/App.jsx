import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Home, Play, Trash2, Plus, 
  ChevronLeft, ChevronRight, ArrowUp, ArrowDown, Minus, Check, AlertCircle, X, Info, AlertTriangle, WifiOff
} from 'lucide-react';
import { ScorePad, DealCards, ScoreChart, GameLog, PlayerCard, Pen, RecordRound, WinningCard } from './CanastraIcons';
import { initializeApp } from 'firebase/app';
import { 
  getAuth, signInWithCustomToken, signInAnonymously, onAuthStateChanged 
} from 'firebase/auth';
import { 
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, onSnapshot, doc, deleteDoc, updateDoc, addDoc, setDoc, serverTimestamp, Timestamp
} from 'firebase/firestore';

// Environment Variables
const appId = typeof __app_id !== 'undefined' ? __app_id : 'canastra-tracker-default';
const firebaseConfig = {
  apiKey: "AIzaSyCBhW9EmmsZw9P9-syHB00-LRs28MdsXxU",
  authDomain: "canastra-tracker.firebaseapp.com",
  projectId: "canastra-tracker",
  storageBucket: "canastra-tracker.firebasestorage.app",
  messagingSenderId: "359491544068",
  appId: "1:359491544068:web:470470559b4ac3d1f24151"
};
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// Firebase Initialization
let app, auth, db;
try {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  try {
    // Keep a copy of the data on the device so the app works offline;
    // changes made offline are queued and synced when back online
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch (cacheError) {
    console.warn("Offline cache unavailable, using online-only mode:", cacheError);
    db = getFirestore(app);
  }
} catch (error) {
  console.error("Firebase initialization error:", error);
}

// Writes resolve only once the server confirms them, which never happens while
// offline. The local cache updates the screen immediately, so don't wait.
const saveInBackground = (promise, label) =>
  promise.catch(err => console.error(label, err));

// Data Paths
const PLAYERS_PATH = `artifacts/${appId}/public/data/players`;
const GAMES_PATH = `artifacts/${appId}/public/data/games`;
const WIN_SCORE = 5000;

// Calculates who the dealer is for a given round index (0-based)
const calculateDealerId = (roundIndex, team1Ids, team2Ids, d1Id, d2Id) => {
  const isD1InT1 = team1Ids.includes(d1Id);
  const teamFirst = isD1InT1 ? team1Ids : team2Ids;
  const teamSecond = isD1InT1 ? team2Ids : team1Ids;

  const d1Index = teamFirst.indexOf(d1Id);
  const d2Index = teamSecond.indexOf(d2Id);

  const cycle = roundIndex % 4;
  if (cycle === 0) return d1Id;
  if (cycle === 1) return d2Id;
  if (cycle === 2) return teamFirst[1 - d1Index]; // Teammate of D1
  if (cycle === 3) return teamSecond[1 - d2Index]; // Teammate of D2
  return null;
};

// Calculates styling and handicap based on score thresholds
const getScoreStyles = (score) => {
  if (score > 3499) return { color: 'text-red-600 dark:text-red-400', bg: 'bg-red-100 dark:bg-red-900/30', handicap: 120 };
  if (score > 2999) return { color: 'text-orange-500 dark:text-orange-400', bg: 'bg-orange-100 dark:bg-orange-900/30', handicap: 90 };
  if (score > 2499) return { color: 'text-amber-500 dark:text-amber-400', bg: 'bg-amber-100 dark:bg-amber-900/30', handicap: 75 };
  return { color: 'text-gray-900 dark:text-gray-100', bg: 'bg-gray-100 dark:bg-gray-800', handicap: 0 };
};

// Keeps a score entry to an optional leading minus sign followed by digits.
// A minus typed anywhere counts (the caret can land before the "-" added by ±).
const sanitizeScoreInput = (value) => {
  const s = String(value ?? '');
  const isNegative = s.includes('-');
  const digits = s.replace(/\D/g, '');
  return (isNegative ? '-' : '') + digits;
};

// Flips the sign of a score entry (iPhone number keypads have no minus key)
const toggleScoreSign = (value) => {
  const s = sanitizeScoreInput(value);
  return s.startsWith('-') ? s.slice(1) : '-' + s;
};

// Final totals for a game
const getGameTotals = (g) => ({
  t1: g.rounds?.reduce((sum, r) => sum + (r.t1Score || 0), 0) || 0,
  t2: g.rounds?.reduce((sum, r) => sum + (r.t2Score || 0), 0) || 0,
});

const isFinishedGame = (g) => {
  const { t1, t2 } = getGameTotals(g);
  return t1 >= WIN_SCORE || t2 >= WIN_SCORE || !!g.isCompleted;
};

// Elo rating per player. Team strength is the average of both partners, and
// partners gain or lose the same amount. Everyone starts at ELO_START.
const ELO_START = 1000;
const ELO_K = 32;
// Returns the current ratings, what each finished match gave team 1 (team 2 got
// the opposite), and what each team gains by winning, for unfinished matches too.
const getElo = (games) => {
  const ratings = {};
  const team1Changes = {};
  const winGains = {};
  const of = (id) => ratings[id] ?? ELO_START;
  const teamElo = (ids) => ids.reduce((s, id) => s + of(id), 0) / ids.length;
  // games are sorted newest first; ratings build up from the oldest
  [...games].reverse().forEach(g => {
    const { t1, t2 } = getGameTotals(g);
    const expected = 1 / (1 + 10 ** ((teamElo(g.team2) - teamElo(g.team1)) / 400));
    winGains[g.id] = { t1: ELO_K * (1 - expected), t2: ELO_K * expected };
    if (!isFinishedGame(g)) return;
    const actual = t1 === t2 ? 0.5 : t1 > t2 ? 1 : 0;
    const change = ELO_K * (actual - expected);
    team1Changes[g.id] = change;
    g.team1.forEach(id => { ratings[id] = of(id) + change; });
    g.team2.forEach(id => { ratings[id] = of(id) - change; });
  });
  return { ratings, team1Changes, winGains };
};

// Stats periods. A match belongs to the year it started in, on this device's clock.
// Elo is built only from the games it is given, so year to date starts everyone
// again at ELO_START on January 1.
const PERIODS = [{ id: 'ytd', label: 'YTD' }, { id: 'all', label: 'All time' }];
const getPeriodGames = (games, period) => {
  if (period === 'all') return games;
  const year = new Date().getFullYear();
  return games.filter(g => g.createdAt?.toDate().getFullYear() === year);
};

// Same as getElo's per-match numbers, but with every year rated on its own, so
// each match shows what it was worth in its year's ranking.
const getYearlyElo = (games) => {
  const byYear = {};
  games.forEach(g => {
    const year = g.createdAt?.toDate().getFullYear();
    (byYear[year] ||= []).push(g);
  });
  const years = Object.values(byYear).map(getElo);
  return {
    team1Changes: Object.assign({}, ...years.map(y => y.team1Changes)),
    winGains: Object.assign({}, ...years.map(y => y.winGains)),
  };
};

const PeriodToggle = ({ period, onChange }) => (
  <div role="group" aria-label="Stats period" className="flex p-1 mb-4 bg-gray-200 dark:bg-gray-700 rounded-xl">
    {PERIODS.map(({ id, label }) => (
      <button key={id} onClick={() => onChange(id)} aria-pressed={period === id} className={`flex-1 py-2 rounded-lg text-sm font-bold transition-colors ${period === id ? 'bg-white dark:bg-gray-900 text-blue-600 dark:text-blue-400 shadow-sm' : 'text-gray-600 dark:text-gray-300'}`}>{label}</button>
    ))}
  </div>
);

// Which team reached a score first (1 or 2). If both pass it in the same
// round, the higher total counts; null if nobody did or they were level.
const firstTeamTo = (g, target) => {
  let t1 = 0, t2 = 0;
  for (const r of g.rounds || []) {
    t1 += r.t1Score || 0;
    t2 += r.t2Score || 0;
    if (t1 >= target || t2 >= target) return t1 === t2 ? null : t1 > t2 ? 1 : 2;
  }
  return null;
};
const COMEBACK_SCORE = 3000; // opponents got here first
const CLOSING_SCORE = 3500;  // own team got here first
const BIG_ROUND = 1000;

// Minutes each round took, from the times rounds were logged. Rounds without
// a time are skipped, and so are long gaps, which are breaks rather than play.
const BREAK_MINUTES = 45;
const getRoundMinutes = (g) => (g.rounds || []).flatMap((r, i) => {
  const from = i === 0 ? g.createdAt : g.rounds[i - 1].loggedAt;
  if (!r.loggedAt || !from) return [];
  const minutes = (r.loggedAt.toMillis() - from.toMillis()) / 60000;
  return minutes >= 0 && minutes <= BREAK_MINUTES ? [minutes] : [];
});

// A player's finished matches, most recent first (games are already sorted newest first)
const getPlayerResults = (games, playerId) => {
  const results = [];
  games.forEach(g => {
    const isT1 = g.team1?.includes(playerId);
    const isT2 = g.team2?.includes(playerId);
    if (!isT1 && !isT2) return;
    if (!isFinishedGame(g)) return;
    const { t1, t2 } = getGameTotals(g);
    const own = isT1 ? t1 : t2;
    const other = isT1 ? t2 : t1;
    results.push({
      gameId: g.id,
      playedAt: g.createdAt,
      isTeam1: !!isT1,
      won: own > other,
      points: own,
      spread: own - other,
      conceded: other,
      rounds: g.rounds?.length || 0,
      roundScores: (g.rounds || []).map(r => (isT1 ? r.t1Score : r.t2Score) || 0),
      roundMinutes: getRoundMinutes(g),
      trailed: firstTeamTo(g, COMEBACK_SCORE) === (isT1 ? 2 : 1),
      ledLate: firstTeamTo(g, CLOSING_SCORE) === (isT1 ? 1 : 2),
      teammateIds: (isT1 ? g.team1 : g.team2).filter(id => id !== playerId),
      opponentIds: isT1 ? g.team2 : g.team1,
    });
  });
  return results;
};

// Headline numbers for a list of results
const summarizeResults = (results) => {
  const matches = results.length;
  const wins = results.filter(r => r.won).length;
  const totalPoints = results.reduce((s, r) => s + r.points, 0);
  const totalRounds = results.reduce((s, r) => s + r.rounds, 0);
  const spreadSum = results.reduce((s, r) => s + r.spread, 0);
  const conceded = results.reduce((s, r) => s + r.conceded, 0);
  const roundScores = results.flatMap(r => r.roundScores);
  const roundMinutes = results.flatMap(r => r.roundMinutes);
  const trailed = results.filter(r => r.trailed);
  const ledLate = results.filter(r => r.ledLate);
  const share = (n, total) => total > 0 ? `${Math.round((n / total) * 100)}%` : '-';
  return {
    matches,
    wins,
    losses: matches - wins,
    totalPoints,
    winPct: matches > 0 ? Math.round((wins / matches) * 100) : 0,
    avgSpread: matches > 0 ? spreadSum / matches : 0,
    ptsPerGame: matches > 0 ? (totalPoints / matches).toFixed(1) : '0',
    ptsPerRound: totalRounds > 0 ? (totalPoints / totalRounds).toFixed(1) : '0',
    roundsPerGame: matches > 0 ? (totalRounds / matches).toFixed(1) : '0',
    concededPerRound: totalRounds > 0 ? (conceded / totalRounds).toFixed(1) : '0',
    minutesPerRound: roundMinutes.length > 0 ? (roundMinutes.reduce((s, m) => s + m, 0) / roundMinutes.length).toFixed(1) : '-',
    comebacks: trailed.filter(r => r.won).length,
    comebackChances: trailed.length,
    comebackRate: share(trailed.filter(r => r.won).length, trailed.length),
    closed: ledLate.filter(r => r.won).length,
    closingChances: ledLate.length,
    closingRate: share(ledLate.filter(r => r.won).length, ledLate.length),
    bigRounds: share(roundScores.filter(p => p >= BIG_ROUND).length, roundScores.length),
    negativeRounds: share(roundScores.filter(p => p < 0).length, roundScores.length),
  };
};

// Ranking order: Elo, then win %, then average spread. Players without matches go last.
const compareRank = (a, b) =>
  (b.matches > 0) - (a.matches > 0) ||
  b.elo - a.elo ||
  b.winPct - a.winPct ||
  Math.round(b.avgSpread) - Math.round(a.avgSpread);

// Everything the ranking needs, for every player
const getStandings = (games, players) => {
  const { ratings } = getElo(games);
  return players.map(p => {
    const results = getPlayerResults(games, p.id);
    return { ...p, results, ...summarizeResults(results), elo: Math.round(ratings[p.id] ?? ELO_START) };
  });
};

// How each player's rank moved with the last finished match:
// positive = climbed, negative = dropped, 0 = same (or no earlier rank to compare)
const getRankChanges = (games, players) => {
  const lastGame = games.find(isFinishedGame);
  const rank = (list) => {
    const rows = getStandings(list, players);
    return Object.fromEntries(rows.map(row => [row.id, {
      matches: row.matches,
      place: rows.filter(other => compareRank(other, row) < 0).length + 1,
    }]));
  };
  const now = rank(games);
  const before = rank(games.filter(g => g !== lastGame));
  return Object.fromEntries(players.map(p => [
    p.id, before[p.id].matches > 0 ? before[p.id].place - now[p.id].place : 0,
  ]));
};

const RankChange = ({ change }) => {
  if (change > 0) return <ArrowUp size={16} strokeWidth={3} role="img" aria-label="Climbed in rank" className="ml-1.5 shrink-0 text-green-600 dark:text-green-400" />;
  if (change < 0) return <ArrowDown size={16} strokeWidth={3} role="img" aria-label="Dropped in rank" className="ml-1.5 shrink-0 text-red-600 dark:text-red-400" />;
  return <Minus size={16} strokeWidth={3} role="img" aria-label="Same rank" className="ml-1.5 shrink-0" />;
};

// Every possible pair of partners with the finished matches they played
// together, fewest first
const getTeamCombinations = (games, players) => {
  const key = (ids) => [...ids].sort().join('|');
  const counts = {};
  games.filter(isFinishedGame).forEach(g => [g.team1, g.team2].forEach(team => {
    counts[key(team)] = (counts[key(team)] || 0) + 1;
  }));
  const sorted = [...players].sort((a, b) => a.name.localeCompare(b.name));
  return sorted
    .flatMap((a, i) => sorted.slice(i + 1).map(b => ({ a, b, matches: counts[key([a.id, b.id])] || 0 })))
    .sort((x, y) => x.matches - y.matches);
};

const formatSpread = (n) => {
  const v = Math.round(n);
  return v > 0 ? `+${v}` : `${v}`;
};

const formatEloChange = (n) => (n > 0 ? '+' : '') + n.toFixed(1);

const eloColor = (n) => {
  if (n > 0) return 'text-green-600 dark:text-green-400';
  if (n < 0) return 'text-red-600 dark:text-red-400';
  return 'text-gray-500 dark:text-gray-400';
};

// One team's Elo points for a match. Finished: points won or lost.
// In progress: points the team gets if it wins.
const getMatchElo = (elo, game, team) => ({
  change: (team === 1 ? 1 : -1) * (elo.team1Changes[game.id] || 0),
  winGain: elo.winGains[game.id][team === 1 ? 't1' : 't2'],
});

const MatchElo = ({ elo, game, team }) => {
  const isFinished = isFinishedGame(game);
  const { change, winGain } = getMatchElo(elo, game, team);
  return (
    <div className={`text-xs font-bold mt-1 whitespace-nowrap ${isFinished ? eloColor(change) : 'text-gray-600 dark:text-gray-300'}`}>
      {isFinished ? `${formatEloChange(change)} Elo` : `Win: ${formatEloChange(winGain)} Elo`}
    </div>
  );
};

// Both teams' Elo points for a match, on one line around a label
const MatchEloRow = ({ label, elo, game }) => {
  const isFinished = isFinishedGame(game);
  const points = (team) => {
    const { change, winGain } = getMatchElo(elo, game, team);
    return (
      <span className={`flex-1 font-mono font-bold ${isFinished ? eloColor(change) : 'text-gray-600 dark:text-gray-300'}`}>
        {formatEloChange(isFinished ? change : winGain)}
      </span>
    );
  };
  return (
    <div className="flex items-center text-center text-xs">
      {points(1)}
      <span className="w-28 shrink-0 text-gray-500 dark:text-gray-400 whitespace-nowrap">{label} Elo{isFinished ? '' : ' if won'}</span>
      {points(2)}
    </div>
  );
};

const spreadColor = (n) => {
  const v = Math.round(n);
  if (v > 0) return 'text-green-600 dark:text-green-400';
  if (v < 0) return 'text-red-600 dark:text-red-400';
  return 'text-gray-500 dark:text-gray-400';
};

// Last five results: green check = win, red X = loss, empty outline = no match yet
const FormCircles = ({ results }) => (
  <div className="flex gap-1 justify-center">
    {[0, 1, 2, 3, 4].map(i => {
      const r = results[i];
      if (!r) return <span key={i} title="No match" className="w-5 h-5 rounded-full border-2 border-gray-300 dark:border-gray-600 shrink-0" />;
      return r.won ? (
        <span key={i} title="Win" className="w-5 h-5 rounded-full bg-green-500 text-white flex items-center justify-center shrink-0"><Check size={12} strokeWidth={4} /></span>
      ) : (
        <span key={i} title="Loss" className="w-5 h-5 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0"><X size={12} strokeWidth={4} /></span>
      );
    })}
  </div>
);

export default function CanastraApp() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [view, setView] = useState('landing'); // landing, players, dashboard, player_details, game_register, new_game, active_game
  
  const [players, setPlayers] = useState([]);
  const [games, setGames] = useState([]);
  const [activeGameId, setActiveGameId] = useState(null);
  const [viewedGameId, setViewedGameId] = useState(null);
  const listScroll = useRef(0);

  // Authentication Setup
  useEffect(() => {
    if (!auth) return;
    const initAuth = async () => {
      try {
        // Reuse the saved sign-in (works offline); only sign in when there is none
        await auth.authStateReady();
        if (auth.currentUser) return;
        if (initialAuthToken) {
          await signInWithCustomToken(auth, initialAuthToken);
        } else {
          await signInAnonymously(auth);
        }
      } catch (err) {
        console.error("Auth error:", err);
      }
    };
    initAuth();

    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthLoading(false);
    });
    // First launch without internet: sign in once the connection returns
    window.addEventListener('online', initAuth);
    return () => { unsubscribe(); window.removeEventListener('online', initAuth); };
  }, []);

  // Connection status, for the offline banner
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, []);

  // Data Fetching
  useEffect(() => {
    if (!user || !db) return;

    // Listen to Players
    const unsubPlayers = onSnapshot(collection(db, PLAYERS_PATH), (snap) => {
      const p = snap.docs.map(doc => ({ id: doc.id, ...doc.data({ serverTimestamps: 'estimate' }) }));
      setPlayers(p.sort((a, b) => a.name.localeCompare(b.name)));
    }, (err) => console.error("Players error:", err));

    // Listen to Games
    const unsubGames = onSnapshot(collection(db, GAMES_PATH), (snap) => {
      // 'estimate' fills in creation times for matches started offline
      const g = snap.docs.map(doc => ({ id: doc.id, ...doc.data({ serverTimestamps: 'estimate' }) }));
      setGames(g.sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0)));
    }, (err) => console.error("Games error:", err));

    return () => { unsubPlayers(); unsubGames(); };
  }, [user]);

  const renderLanding = () => (
    <div className="flex flex-col items-center justify-center space-y-4 p-4 min-h-[80vh]">
      <div className="w-24 h-24 bg-blue-600 text-white rounded-full flex items-center justify-center mb-6 shadow-lg shadow-blue-200 dark:shadow-blue-900/50">
        <ScorePad size={48} />
      </div>
      <h1 className="text-3xl font-black text-gray-800 dark:text-gray-100 mb-8 text-center tracking-tight">Canastra Tracker</h1>
      
      <button onClick={() => setView('new_game')} className="w-full max-w-sm flex items-center p-4 bg-blue-600 text-white rounded-2xl shadow-md hover:bg-blue-700 transition-colors active:scale-95">
        <DealCards className="mr-4" /> <span className="text-lg font-bold">Start New Match</span>
      </button>
      <button onClick={() => setView('dashboard')} className="w-full max-w-sm flex items-center p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors active:scale-95">
        <ScoreChart className="mr-4 text-blue-500" /> <span className="text-lg font-semibold dark:text-gray-200">Dashboard & Metrics</span>
      </button>
      <button onClick={() => setView('game_register')} className="w-full max-w-sm flex items-center p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors active:scale-95">
        <GameLog className="mr-4 text-blue-500" /> <span className="text-lg font-semibold dark:text-gray-200">Game Register</span>
      </button>
      <button onClick={() => setView('players')} className="w-full max-w-sm flex items-center p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors active:scale-95">
        <PlayerCard className="mr-4 text-blue-500" /> <span className="text-lg font-semibold dark:text-gray-200">Player Register</span>
      </button>
    </div>
  );

  const [newPlayerName, setNewPlayerName] = useState('');
  const [newPlayerInitials, setNewPlayerInitials] = useState('');
  const [editingPlayerId, setEditingPlayerId] = useState(null);
  const [playerDeleteConfirm, setPlayerDeleteConfirm] = useState(false);

  const resetPlayerForm = () => {
    setNewPlayerName('');
    setNewPlayerInitials('');
    setEditingPlayerId(null);
    setPlayerDeleteConfirm(false);
  };

  const handleSelectPlayer = (p) => {
    if (editingPlayerId === p.id) { resetPlayerForm(); return; }
    setEditingPlayerId(p.id);
    setNewPlayerName(p.name || '');
    setNewPlayerInitials(p.initials || '');
    setPlayerDeleteConfirm(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSavePlayer = (e) => {
    e.preventDefault();
    if (!newPlayerName.trim() || !newPlayerInitials.trim() || !user) return;
    const data = {
      name: newPlayerName.trim(),
      initials: newPlayerInitials.trim().toUpperCase(),
    };
    saveInBackground(
      editingPlayerId
        ? updateDoc(doc(db, PLAYERS_PATH, editingPlayerId), data)
        : addDoc(collection(db, PLAYERS_PATH), { ...data, createdAt: serverTimestamp() }),
      "Error saving player:"
    );
    resetPlayerForm();
  };

  const countGamesWithPlayer = (playerId) =>
    games.filter(g => g.team1?.includes(playerId) || g.team2?.includes(playerId)).length;

  const handleDeletePlayer = () => {
    if (!editingPlayerId || !user) return;
    if (countGamesWithPlayer(editingPlayerId) > 0) { setPlayerDeleteConfirm(false); return; }
    saveInBackground(deleteDoc(doc(db, PLAYERS_PATH, editingPlayerId)), "Error deleting player:");
    resetPlayerForm();
  };

  const renderPlayers = () => {
    const editingPlayer = players.find(p => p.id === editingPlayerId);
    const isEditing = Boolean(editingPlayerId);
    const gamesWithPlayer = isEditing ? countGamesWithPlayer(editingPlayerId) : 0;
    const canDeletePlayer = isEditing && gamesWithPlayer === 0;

    return (
    <div className="p-4 max-w-lg mx-auto">
      <div className="flex items-center mb-6">
        <button onClick={() => { resetPlayerForm(); setView('landing'); }} className="p-2 mr-2 bg-gray-100 dark:bg-gray-800 rounded-full active:scale-95"><ChevronLeft /></button>
        <h2 className="text-2xl font-bold dark:text-white">Player Register</h2>
      </div>

      <form onSubmit={handleSavePlayer} className={`bg-white dark:bg-gray-800 p-5 rounded-2xl shadow-sm border mb-6 relative overflow-hidden ${isEditing ? 'border-blue-400 dark:border-blue-500' : 'border-gray-200 dark:border-gray-700'}`}>
        <h3 className="font-semibold mb-3 dark:text-white flex items-center">
          {isEditing
            ? <><Pen size={18} className="mr-2 text-blue-500"/> Edit Player</>
            : <><Plus size={18} className="mr-2 text-blue-500"/> Add New Player</>}
        </h3>
        <div className="space-y-3">
          <input type="text" placeholder="Full Name" value={newPlayerName} onChange={e => setNewPlayerName(e.target.value)}
            className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-shadow" required />
          <input type="text" placeholder="Initials (e.g. JD)" maxLength={4} value={newPlayerInitials} onChange={e => setNewPlayerInitials(e.target.value)}
            className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-shadow uppercase" required />
          <button type="submit" className="w-full bg-blue-600 text-white p-3 rounded-xl font-bold hover:bg-blue-700 flex items-center justify-center transition-colors active:scale-95">
            {isEditing ? <><Check size={18} className="mr-2" /> Save Changes</> : 'Save Player'}
          </button>
          {isEditing && (
            <div className="flex gap-3">
              <button type="button" onClick={resetPlayerForm} className="flex-1 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-white p-3 rounded-xl font-semibold active:scale-95">
                Cancel
              </button>
              <button type="button" onClick={() => canDeletePlayer && setPlayerDeleteConfirm(true)} disabled={!canDeletePlayer}
                className={`flex-1 p-3 rounded-xl font-semibold flex items-center justify-center ${canDeletePlayer ? 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 active:scale-95' : 'bg-gray-100 dark:bg-gray-700/50 text-gray-400 dark:text-gray-500 cursor-not-allowed'}`}>
                <Trash2 size={18} className="mr-2" /> Delete
              </button>
            </div>
          )}
          {isEditing && !canDeletePlayer && (
            <p className="text-xs text-gray-500 dark:text-gray-400 flex items-start">
              <Info size={14} className="mr-1 mt-0.5 shrink-0" />
              {editingPlayer?.name || 'This player'} can't be deleted because they appear in {gamesWithPlayer} saved game{gamesWithPlayer === 1 ? '' : 's'}.
            </p>
          )}
        </div>

        {canDeletePlayer && playerDeleteConfirm && (
          <div className="absolute inset-0 bg-white/95 dark:bg-gray-800/95 z-20 flex flex-col items-center justify-center p-5 text-center">
            <AlertTriangle size={32} className="mb-2 text-red-500" />
            <p className="font-bold text-gray-800 dark:text-gray-100 mb-1">Delete {editingPlayer?.name || 'this player'} permanently?</p>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">This cannot be undone.</p>
            <div className="flex space-x-3 w-full max-w-[260px]">
              <button type="button" onClick={() => setPlayerDeleteConfirm(false)} className="flex-1 px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-white rounded-xl font-semibold active:scale-95">Cancel</button>
              <button type="button" onClick={handleDeletePlayer} className="flex-1 px-4 py-2 bg-red-600 text-white rounded-xl font-semibold active:scale-95">Delete</button>
            </div>
          </div>
        )}
      </form>

      <div className="space-y-2">
        <h3 className="font-semibold text-gray-600 dark:text-gray-300 mb-3 px-1">Registered Players ({players.length})</h3>
        {players.length === 0 ? (
          <p className="text-gray-500 text-center py-6 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-dashed border-gray-300 dark:border-gray-700">No players added yet.</p>
        ) : players.map(p => {
          const isSelected = p.id === editingPlayerId;
          return (
            <button type="button" key={p.id} onClick={() => handleSelectPlayer(p)}
              className={`w-full text-left flex justify-between items-center p-4 bg-white dark:bg-gray-800 border rounded-xl shadow-sm transition-colors active:scale-[0.99] ${isSelected ? 'border-blue-500 ring-2 ring-blue-500/40' : 'border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
              <span className="font-semibold dark:text-white">{p.name}</span>
              <span className="flex items-center gap-3">
                <span className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 px-3 py-1 rounded-lg text-sm font-black tracking-widest">{p.initials}</span>
                <Pen size={16} className={isSelected ? 'text-blue-500' : 'text-gray-300 dark:text-gray-500'} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
    );
  };

  const [statsPlayerId, setStatsPlayerId] = useState(null);
  const [statsPeriod, setStatsPeriod] = useState('ytd'); // shared by the dashboard and player details
  const statsGames = getPeriodGames(games, statsPeriod);
  const noMatchesText = statsPeriod === 'ytd' ? `No finished matches in ${new Date().getFullYear()} yet.` : 'No finished matches yet.';

  const renderDashboard = () => {
    // Calculate metrics in-memory
    const rankChanges = getRankChanges(statsGames, players);
    const stats = getStandings(statsGames, players).map(s => ({ ...s, rankChange: rankChanges[s.id] })).sort((a, b) => compareRank(a, b) || a.name.localeCompare(b.name));

    const openPlayer = (id) => { setStatsPlayerId(id); setView('player_details'); window.scrollTo(0, 0); };

    return (
      <div className="p-4 max-w-4xl mx-auto">
        <div className="flex items-center mb-6">
          <button onClick={() => setView('landing')} className="p-2 mr-2 bg-gray-100 dark:bg-gray-800 rounded-full active:scale-95"><ChevronLeft /></button>
          <h2 className="text-2xl font-bold dark:text-white">Dashboard</h2>
        </div>

        <PeriodToggle period={statsPeriod} onChange={setStatsPeriod} />
        {stats.length > 0 && !statsGames.some(isFinishedGame) && <p className="text-sm text-gray-500 dark:text-gray-400 mb-3 px-1">{noMatchesText}</p>}

        <div className="overflow-auto max-h-[max(18rem,calc(100dvh-16rem))] bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700">
          <table className="w-full text-left border-collapse min-w-[1010px]">
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-20 bg-gray-50 dark:bg-gray-700 shadow-[inset_-1px_-1px_0_#e5e7eb] dark:shadow-[inset_-1px_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200">Player</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Elo</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Win %</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Avg Spread</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Pts/Round</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Pts/Game</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Games</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Rounds/Game</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Wins</th>
                <th className="sticky top-0 z-10 bg-gray-50 dark:bg-gray-700 shadow-[inset_0_-1px_0_#e5e7eb] dark:shadow-[inset_0_-1px_0_#4b5563] p-4 font-bold text-gray-700 dark:text-gray-200 text-center whitespace-nowrap">Last 5</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(s => (
                <tr key={s.id} onClick={() => openPlayer(s.id)} className="group border-b border-gray-100 dark:border-gray-700 last:border-0 hover:bg-gray-50 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 transition-colors cursor-pointer">
                  <td className="sticky left-0 z-10 bg-white dark:bg-gray-800 group-hover:bg-gray-50 group-active:bg-gray-100 dark:group-hover:bg-gray-700 dark:group-active:bg-gray-700 transition-colors shadow-[inset_-1px_0_0_#e5e7eb] dark:shadow-[inset_-1px_0_0_#4b5563] p-4">
                    <div className="font-bold dark:text-white flex items-center whitespace-nowrap">{s.name}<RankChange change={s.rankChange} /><ChevronRight size={16} className="ml-1 text-gray-300 dark:text-gray-500" /></div>
                    <div className="text-xs font-bold text-gray-400">{s.initials}</div>
                  </td>
                  <td className="p-4 text-center font-mono font-black text-lg text-blue-600 dark:text-blue-400">{s.matches > 0 ? s.elo : '-'}</td>
                  <td className="p-4 text-center font-medium text-blue-600 dark:text-blue-400">{s.winPct}%</td>
                  <td className={`p-4 text-center font-mono font-bold ${spreadColor(s.avgSpread)}`}>{formatSpread(s.avgSpread)}</td>
                  <td className="p-4 text-center font-mono font-medium text-blue-600 dark:text-blue-400">{s.ptsPerRound}</td>
                  <td className="p-4 text-center font-mono font-medium text-blue-600 dark:text-blue-400">{s.ptsPerGame}</td>
                  <td className="p-4 text-center font-medium text-blue-600 dark:text-blue-400">{s.matches}</td>
                  <td className="p-4 text-center font-mono font-medium text-blue-600 dark:text-blue-400">{s.roundsPerGame}</td>
                  <td className="p-4 text-center text-green-600 dark:text-green-400 font-bold">{s.wins}</td>
                  <td className="p-4 text-center"><FormCircles results={s.results} /></td>
                </tr>
              ))}
              {stats.length === 0 && (
                <tr><td colSpan="10" className="p-8 text-center text-gray-500">No gameplay data available yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {stats.length > 0 && <p className="text-xs text-gray-400 mt-3 px-1">Ranked by Elo: everyone starts {statsPeriod === 'ytd' ? 'each year ' : ''}at 1000, and beating a stronger team earns more. Arrows show how the last finished match changed each rank. Tap a player for adversaries and partners. Last 5 shows the most recent match on the left.</p>}
      </div>
    );
  };

  const renderPlayerDetails = () => {
    const player = players.find(p => p.id === statsPlayerId);
    if (!player) {
      return (
        <div className="p-4 max-w-lg mx-auto text-center text-gray-500">
          <p className="mb-4">Player not found.</p>
          <button onClick={() => setView('dashboard')} className="px-4 py-2 bg-gray-200 dark:bg-gray-700 rounded-xl font-semibold">Back to Dashboard</button>
        </div>
      );
    }

    const results = getPlayerResults(statsGames, player.id);
    const summary = summarizeResults(results);
    const { team1Changes } = getElo(statsGames);
    const initialsOf = (ids) => ids.map(id => players.find(p => p.id === id)?.initials || '?').join(' & ');

    const buildRows = (key) => {
      const map = {};
      results.forEach(r => {
        r[key].forEach(id => {
          if (!map[id]) map[id] = { id, games: 0, wins: 0, spreadSum: 0 };
          map[id].games++;
          if (r.won) map[id].wins++;
          map[id].spreadSum += r.spread;
        });
      });
      return Object.values(map).map(row => {
        const other = players.find(p => p.id === row.id);
        return {
          ...row,
          name: other?.name || 'Unknown player',
          initials: other?.initials || '?',
          losses: row.games - row.wins,
          winPct: Math.round((row.wins / row.games) * 100),
          avgSpread: row.spreadSum / row.games,
        };
      }).sort((a, b) =>
        b.winPct - a.winPct ||
        Math.round(b.avgSpread) - Math.round(a.avgSpread) ||
        a.name.localeCompare(b.name)
      );
    };

    const renderRelationTable = (title, subtitle, rows) => (
      <div className="mb-6">
        <h3 className="font-black text-lg dark:text-white px-1">{title}</h3>
        <p className="text-xs text-gray-400 mb-2 px-1">{subtitle}</p>
        <div className="overflow-x-auto bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-gray-50 dark:bg-gray-700 border-b border-gray-200 dark:border-gray-600 text-xs uppercase tracking-wide whitespace-nowrap text-gray-500 dark:text-gray-300">
                <th className="pl-3 pr-2 py-3 font-bold">Player</th>
                <th className="px-2 py-3 font-bold text-center">Matches</th>
                <th className="px-2 py-3 font-bold text-center">W-L</th>
                <th className="px-2 py-3 font-bold text-center">Win %</th>
                <th className="px-2 py-3 font-bold text-center">Avg Spread</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="border-b border-gray-100 dark:border-gray-700 last:border-0">
                  <td className="pl-3 pr-2 py-3">
                    <div className="font-bold dark:text-white">{r.name}</div>
                    <div className="text-xs font-bold text-gray-400">{r.initials}</div>
                  </td>
                  <td className="px-2 py-3 text-center font-medium dark:text-gray-300">{r.games}</td>
                  <td className="px-2 py-3 text-center font-mono font-bold whitespace-nowrap"><span className="text-green-600 dark:text-green-400">{r.wins}</span><span className="text-gray-400">-</span><span className="text-red-600 dark:text-red-400">{r.losses}</span></td>
                  <td className="px-2 py-3 text-center font-medium dark:text-gray-300">{r.winPct}%</td>
                  <td className={`px-2 py-3 text-center font-mono font-bold ${spreadColor(r.avgSpread)}`}>{formatSpread(r.avgSpread)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan="5" className="p-6 text-center text-gray-500">{noMatchesText}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );

    return (
      <div className="p-4 max-w-lg mx-auto pb-12">
        <div className="flex items-center mb-6">
          <button onClick={() => setView('dashboard')} className="p-2 mr-2 bg-gray-100 dark:bg-gray-800 rounded-full active:scale-95"><ChevronLeft /></button>
          <h2 className="text-2xl font-bold dark:text-white">{player.name}</h2>
          <span className="ml-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 px-3 py-1 rounded-lg text-sm font-black tracking-widest">{player.initials}</span>
        </div>

        <PeriodToggle period={statsPeriod} onChange={setStatsPeriod} />

        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-4 mb-6">
          <div className="grid grid-cols-3 gap-x-2 gap-y-4 text-center mb-4">
            <div><div className="text-xs font-bold text-gray-400 uppercase">Matches</div><div className="text-xl font-black dark:text-white">{summary.matches}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">W-L</div><div className="text-xl font-black font-mono"><span className="text-green-600 dark:text-green-400">{summary.wins}</span><span className="text-gray-400">-</span><span className="text-red-600 dark:text-red-400">{summary.losses}</span></div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Win %</div><div className="text-xl font-black dark:text-white">{summary.winPct}%</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Avg Spread</div><div className={`text-xl font-black font-mono ${spreadColor(summary.avgSpread)}`}>{formatSpread(summary.avgSpread)}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Pts/Game</div><div className="text-xl font-black dark:text-white">{summary.ptsPerGame}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Rounds/Game</div><div className="text-xl font-black dark:text-white">{summary.roundsPerGame}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Conceded/Rd</div><div className="text-xl font-black dark:text-white">{summary.concededPerRound}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Min/Round</div><div className="text-xl font-black dark:text-white">{summary.minutesPerRound}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Big Rounds</div><div className="text-xl font-black dark:text-white">{summary.bigRounds}</div><div className="text-xs text-gray-400">1,000+ pts</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Comebacks</div><div className="text-xl font-black dark:text-white">{summary.comebackRate}</div><div className="text-xs text-gray-400">{summary.comebacks} of {summary.comebackChances}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Closing</div><div className="text-xl font-black dark:text-white">{summary.closingRate}</div><div className="text-xs text-gray-400">{summary.closed} of {summary.closingChances}</div></div>
            <div><div className="text-xs font-bold text-gray-400 uppercase">Negative Rds</div><div className="text-xl font-black dark:text-white">{summary.negativeRounds}</div><div className="text-xs text-gray-400">below 0 pts</div></div>
          </div>
          <div className="flex items-center justify-center gap-3">
            <span className="text-xs font-bold text-gray-400 uppercase">Last 5</span>
            <FormCircles results={results} />
          </div>
          <p className="text-xs text-gray-400 mt-4 text-center">Comebacks: matches won after the other team reached 3,000 first. Closing: matches won after your team reached 3,500 first. Min/Round leaves out breaks over 45 minutes.</p>
        </div>

        {renderRelationTable('Adversaries', 'Record and average point spread when playing against each player', buildRows('opponentIds'))}
        {renderRelationTable('Partners', 'Record and average point spread when teamed with each player', buildRows('teammateIds'))}

        <div className="mb-6">
          <h3 className="font-black text-lg dark:text-white px-1">Match History</h3>
          <p className="text-xs text-gray-400 mb-2 px-1">Newest first, with the Elo points each match added or took away</p>
          <div className="overflow-x-auto bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-700 border-b border-gray-200 dark:border-gray-600 text-xs uppercase tracking-wide whitespace-nowrap text-gray-500 dark:text-gray-300">
                  <th className="pl-3 pr-2 py-3 font-bold">Date</th>
                  <th className="px-2 py-3 font-bold">Match</th>
                  <th className="px-2 py-3 font-bold text-center">Elo</th>
                  <th className="px-2 py-3 font-bold text-center">Spread</th>
                </tr>
              </thead>
              <tbody>
                {results.map(m => {
                  const eloChange = (m.isTeam1 ? 1 : -1) * (team1Changes[m.gameId] || 0);
                  return (
                    <tr key={m.gameId} className="border-b border-gray-100 dark:border-gray-700 last:border-0">
                      <td className="pl-3 pr-2 py-3 whitespace-nowrap">
                        <div className="font-bold dark:text-white">{m.playedAt?.toDate().toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
                        <div className="text-xs text-gray-400">{m.playedAt?.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                      </td>
                      <td className="px-2 py-3">
                        <div className="font-bold dark:text-white">with {initialsOf(m.teammateIds)}</div>
                        <div className="text-xs text-gray-400">vs {initialsOf(m.opponentIds)}</div>
                      </td>
                      <td className={`px-2 py-3 text-center font-mono font-bold ${eloColor(eloChange)}`}>{formatEloChange(eloChange)}</td>
                      <td className="px-2 py-3 text-center">
                        <div className={`font-mono font-bold ${spreadColor(m.spread)}`}>{formatSpread(m.spread)}</div>
                        <div className="text-xs text-gray-400 whitespace-nowrap">{m.points}-{m.conceded}</div>
                      </td>
                    </tr>
                  );
                })}
                {results.length === 0 && (
                  <tr><td colSpan="4" className="p-6 text-center text-gray-500">{noMatchesText}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  };

  const [deleteConfirmId, setDeleteConfirmId] = useState(null);

  const renderGameRegister = () => {
    const openGame = (gameId) => {
      listScroll.current = window.scrollY;
      setViewedGameId(gameId);
      setView('match_details');
      window.scrollTo(0, 0);
    };

    const getInitials = (ids) => ids.map(id => players.find(p => p.id === id)?.initials || '?').join(' & ');
    const allTimeElo = getElo(games);
    const yearlyElo = getYearlyElo(games);

    return (
      <div className="p-4 max-w-lg mx-auto pb-12">
        <div className="flex items-center mb-6">
          <button onClick={() => setView('landing')} className="p-2 mr-2 bg-gray-100 dark:bg-gray-800 rounded-full active:scale-95"><ChevronLeft /></button>
          <h2 className="text-2xl font-bold dark:text-white">Game Register</h2>
        </div>

        <div className="space-y-4">
          {games.map(g => {
            const t1Score = g.rounds?.reduce((sum, r) => sum + (r.t1Score || 0), 0) || 0;
            const t2Score = g.rounds?.reduce((sum, r) => sum + (r.t2Score || 0), 0) || 0;
            const isFinished = t1Score >= WIN_SCORE || t2Score >= WIN_SCORE || g.isCompleted;

            return (
              <button key={g.id} onClick={() => openGame(g.id)} className="block w-full text-left bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5 shadow-sm transition-all active:scale-[0.98]">
                <div className="flex justify-between items-start mb-4">
                  <div>
                    <span className={`text-xs font-black uppercase tracking-wider px-3 py-1 rounded-lg ${isFinished ? 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300' : 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'}`}>
                      {isFinished ? 'Completed' : 'In Progress'}
                    </span>
                    <div className="text-xs text-gray-400 mt-2 font-medium">
                      {g.createdAt?.toDate().toLocaleDateString()} {g.createdAt?.toDate().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}
                    </div>
                  </div>
                  <ChevronRight size={20} className="text-gray-300 dark:text-gray-500 shrink-0" />
                </div>

                <div className="flex justify-between items-center text-center bg-gray-50 dark:bg-gray-900 p-4 rounded-xl">
                  <div className="flex-1">
                    <div className="text-xs font-bold text-gray-500 dark:text-gray-400 mb-1 tracking-wide">{getInitials(g.team1)}</div>
                    <div className={`text-3xl font-black ${t1Score >= WIN_SCORE ? 'text-green-500' : 'text-gray-900 dark:text-white'}`}>{t1Score}</div>
                  </div>
                  <div className="px-4 text-gray-300 dark:text-gray-600 font-black text-xl italic">vs</div>
                  <div className="flex-1">
                    <div className="text-xs font-bold text-gray-500 dark:text-gray-400 mb-1 tracking-wide">{getInitials(g.team2)}</div>
                    <div className={`text-3xl font-black ${t2Score >= WIN_SCORE ? 'text-green-500' : 'text-gray-900 dark:text-white'}`}>{t2Score}</div>
                  </div>
                </div>
                <div className="mt-3 px-4 space-y-1">
                  <MatchEloRow label={g.createdAt?.toDate().getFullYear() === new Date().getFullYear() ? 'YTD' : g.createdAt?.toDate().getFullYear()} elo={yearlyElo} game={g} />
                  <MatchEloRow label="All time" elo={allTimeElo} game={g} />
                </div>
              </button>
            );
          })}
          {games.length === 0 && (
            <div className="text-center py-10 bg-white dark:bg-gray-800 rounded-2xl border border-dashed border-gray-300 dark:border-gray-700">
              <GameLog className="mx-auto text-gray-400 mb-3" size={32} />
              <p className="text-gray-500 font-medium">No games recorded yet.</p>
            </div>
          )}
        </div>
      </div>
    );
  };

  // Read-only match, opened from the Game Register
  const renderMatchDetails = () => {
    const backToList = () => {
      setDeleteConfirmId(null);
      setView('game_register');
      requestAnimationFrame(() => window.scrollTo(0, listScroll.current));
    };
    const backButton = (
      <button onClick={backToList} aria-label="Back to Game Register" className="p-2 bg-gray-100 dark:bg-gray-800 dark:text-white rounded-full active:scale-95"><ChevronLeft /></button>
    );

    const game = games.find(g => g.id === viewedGameId);
    if (!game) return <div className="p-4 max-w-lg mx-auto">{backButton}<p className="mt-6 text-center text-gray-500">This match no longer exists.</p></div>;

    const rounds = game.rounds || [];
    const { t1, t2 } = getGameTotals(game);
    const isFinished = isFinishedGame(game);
    const getInitials = (ids) => ids.map(id => players.find(p => p.id === id)?.initials || '?').join(' & ');
    const t1Initials = getInitials(game.team1);
    const t2Initials = getInitials(game.team2);

    const handleEdit = () => {
      setActiveGameId(game.id);
      setView('active_game');
      window.scrollTo(0, 0);
    };
    const handleDelete = () => {
      if (!user) return;
      saveInBackground(deleteDoc(doc(db, GAMES_PATH, game.id)), "Error deleting game:");
      backToList();
    };

    return (
      <div className="p-4 max-w-lg mx-auto pb-12">
        <div className="flex items-center gap-2 mb-6">
          {backButton}
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-bold leading-tight dark:text-white">{isFinished ? 'Match' : 'In Progress'}</h2>
            <div className="text-xs text-gray-400 font-medium">{game.createdAt?.toDate().toLocaleDateString()} {game.createdAt?.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
          </div>
          <button onClick={handleEdit} className="flex items-center px-3 py-2 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-xl font-bold text-sm active:scale-95">
            {isFinished ? <><Pen size={16} className="mr-1.5" /> Edit</> : <><Play size={16} className="mr-1.5" /> Resume</>}
          </button>
          <button onClick={() => setDeleteConfirmId(game.id)} className="flex items-center px-3 py-2 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-xl font-bold text-sm active:scale-95">
            <Trash2 size={16} className="mr-1.5" /> Delete
          </button>
        </div>

        <div className="flex gap-4 mb-4">
          {[[t1Initials, t1, t1 > t2], [t2Initials, t2, t2 > t1]].map(([initials, total, ahead], i) => (
            <div key={i} className={`flex-1 rounded-3xl p-4 text-center shadow-sm border ${isFinished && ahead ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800' : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700'}`}>
              <h3 className="text-xl font-black text-gray-700 dark:text-gray-200 leading-tight tracking-wide">{initials}</h3>
              <div className={`text-5xl font-black tracking-tighter my-1 ${isFinished && ahead ? 'text-green-600 dark:text-green-400' : 'text-gray-900 dark:text-white'}`}>{total}</div>
              <div className="h-5 text-sm font-bold text-green-600 dark:text-green-400">{isFinished && (ahead ? 'Winners' : t1 === t2 ? 'Tie' : '')}</div>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
          <table className="w-full text-center text-sm">
            <thead>
              <tr className="bg-gray-50 dark:bg-gray-700 border-b border-gray-200 dark:border-gray-600 text-xs uppercase tracking-widest text-gray-500 dark:text-gray-400 font-black">
                <th className="py-4 px-2">Rnd</th>
                <th className="py-4 px-2">Dlr</th>
                <th className="py-4 px-2 text-blue-500">{t1Initials}</th>
                <th className="py-4 px-2 text-emerald-500">{t2Initials}</th>
              </tr>
            </thead>
            <tbody>
              {rounds.map((r, idx) => (
                <tr key={idx} className="border-b border-gray-100 dark:border-gray-700 last:border-0">
                  <td className="py-3 px-2 font-bold text-gray-500 dark:text-gray-300">{r.r}</td>
                  <td className="py-3 px-2 font-bold text-gray-400">{getInitials([r.dealerId])}</td>
                  <td className="py-3 px-2 font-mono font-bold text-base dark:text-white">{r.t1Score}</td>
                  <td className="py-3 px-2 font-mono font-bold text-base dark:text-white">{r.t2Score}</td>
                </tr>
              ))}
              {rounds.length === 0 && (
                <tr><td colSpan="4" className="py-8 text-gray-400 font-medium">No rounds recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {deleteConfirmId === game.id && (
          <div className="fixed inset-0 z-50 bg-gray-900/40 dark:bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div role="alertdialog" aria-label="Delete match" className="bg-white dark:bg-gray-800 rounded-3xl p-6 w-full max-w-sm text-center shadow-2xl">
              <p className="font-black text-lg text-gray-900 dark:text-white mb-1">Delete this match permanently?</p>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-5">{t1Initials} {t1} vs {t2Initials} {t2}</p>
              <div className="flex gap-3">
                <button onClick={() => setDeleteConfirmId(null)} className="flex-1 px-4 py-3 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-white rounded-xl font-semibold active:scale-95">Cancel</button>
                <button onClick={handleDelete} className="flex-1 px-4 py-3 bg-red-600 text-white rounded-xl font-semibold active:scale-95">Delete</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const [setupState, setSetupState] = useState({ t1p1: '', t1p2: '', t2p1: '', t2p2: '', d1: '', d2: '' });
  const [combinationsOpen, setCombinationsOpen] = useState(false);

  const renderNewGame = () => {
    const handleSetupChange = (field, val) => setSetupState(prev => ({ ...prev, [field]: val }));
    
    const t1 = [setupState.t1p1, setupState.t1p2].filter(Boolean);
    const t2 = [setupState.t2p1, setupState.t2p2].filter(Boolean);
    const allSelectedPlayers = [...t1, ...t2];
    const uniquePlayers = new Set(allSelectedPlayers);
    const isTeamsValid = allSelectedPlayers.length === 4 && uniquePlayers.size === 4;

    const availableD1 = isTeamsValid ? allSelectedPlayers : [];
    
    // Dealers default to the first player of each team. A dealer picked by hand
    // is kept for as long as it still fits the selected teams.
    const d1 = availableD1.includes(setupState.d1) ? setupState.d1 : availableD1[0] || '';
    const availableD2 = !d1 ? [] : t1.includes(d1) ? t2 : t1; // D2 MUST be from opposing team
    const d2 = availableD2.includes(setupState.d2) ? setupState.d2 : availableD2[0] || '';

    const isReady = isTeamsValid && d1 && d2;

    const handleStart = () => {
      if (!isReady || !user) return;
      const newGameData = {
        team1: t1,
        team2: t2,
        d1,
        d2,
        rounds: [],
        isCompleted: false,
        createdAt: serverTimestamp()
      };
      // Create the ID on the device so the match can start without a connection
      const docRef = doc(collection(db, GAMES_PATH));
      saveInBackground(setDoc(docRef, newGameData), "Error starting game:");
      setActiveGameId(docRef.id);
      setSetupState({ t1p1: '', t1p2: '', t2p1: '', t2p2: '', d1: '', d2: '' });
      setView('active_game');
    };

    return (
      <div className="p-4 max-w-lg mx-auto pb-10">
        <div className="flex items-center mb-6">
          <button onClick={() => setView('landing')} className="p-2 mr-2 bg-gray-100 dark:bg-gray-800 rounded-full active:scale-95"><ChevronLeft /></button>
          <h2 className="text-2xl font-bold dark:text-white">Setup Canastra Game</h2>
        </div>

        {players.length < 4 ? (
          <div className="p-5 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 rounded-2xl border border-amber-200 shadow-sm flex flex-col items-center text-center">
            <AlertCircle size={40} className="mb-3 text-amber-500" />
            <h3 className="font-bold text-lg mb-1">Not Enough Players</h3>
            <p className="text-sm">You need at least 4 registered players to start a Canastra game.</p>
            <button onClick={() => setView('players')} className="mt-4 px-4 py-2 bg-amber-200 dark:bg-amber-800 rounded-lg font-bold">Go to Player Register</button>
          </div>
        ) : (
          <div className="space-y-5">
            <button onClick={() => setCombinationsOpen(true)} className="w-full flex items-center p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm active:scale-95 transition-all">
              <PlayerCard className="mr-3 text-blue-500 shrink-0" />
              <span className="font-bold dark:text-gray-200">Team Combinations</span>
              <ChevronRight size={20} className="ml-auto text-gray-300 dark:text-gray-500" />
            </button>

            {combinationsOpen && (
              <div style={{ margin: 0 }} className="fixed inset-0 z-50 bg-gray-900/40 dark:bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setCombinationsOpen(false)}>
                <div role="dialog" aria-label="Team combinations" onClick={(e) => e.stopPropagation()} className="bg-white dark:bg-gray-800 rounded-3xl w-full max-w-md max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl">
                  <div className="flex items-start justify-between gap-3 p-4">
                    <div>
                      <h3 className="text-xl font-black dark:text-white">Team Combinations</h3>
                      <p className="text-xs text-gray-400 mt-1">Finished matches each pair has played together, fewest first</p>
                    </div>
                    <button onClick={() => setCombinationsOpen(false)} aria-label="Close" className="p-2 bg-gray-100 dark:bg-gray-700 rounded-full active:scale-95"><X size={24} className="text-gray-600 dark:text-gray-300" /></button>
                  </div>
                  <div className="overflow-y-auto overscroll-contain">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-300">
                          <th className="sticky top-0 bg-gray-50 dark:bg-gray-700 px-4 py-3 font-bold">Team</th>
                          <th className="sticky top-0 bg-gray-50 dark:bg-gray-700 px-4 py-3 font-bold text-center">Matches</th>
                        </tr>
                      </thead>
                      <tbody>
                        {getTeamCombinations(games, players).map(({ a, b, matches }) => (
                          <tr key={`${a.id}|${b.id}`} className="border-b border-gray-100 dark:border-gray-700 last:border-0">
                            <td className="px-4 py-2.5">
                              <div className="font-bold dark:text-white">{a.name} & {b.name}</div>
                              <div className="text-xs font-bold text-gray-400">{a.initials} & {b.initials}</div>
                            </td>
                            <td className="px-4 py-2.5 text-center font-mono font-bold text-lg text-blue-600 dark:text-blue-400">{matches}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* Team 1 Setup */}
            <div className="bg-white dark:bg-gray-800 p-5 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h3 className="font-black text-lg mb-4 text-blue-600 dark:text-blue-400">Team 1</h3>
              <div className="space-y-3">
                <select value={setupState.t1p1} onChange={(e) => handleSetupChange('t1p1', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none font-medium">
                  <option value="">Select Player 1</option>
                  {players.map(p => <option key={p.id} value={p.id} disabled={allSelectedPlayers.includes(p.id) && p.id !== setupState.t1p1}>{p.name} ({p.initials})</option>)}
                </select>
                <select value={setupState.t1p2} onChange={(e) => handleSetupChange('t1p2', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none font-medium">
                  <option value="">Select Player 2</option>
                  {players.map(p => <option key={p.id} value={p.id} disabled={allSelectedPlayers.includes(p.id) && p.id !== setupState.t1p2}>{p.name} ({p.initials})</option>)}
                </select>
              </div>
            </div>

            {/* Team 2 Setup */}
            <div className="bg-white dark:bg-gray-800 p-5 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <h3 className="font-black text-lg mb-4 text-emerald-600 dark:text-emerald-400">Team 2</h3>
              <div className="space-y-3">
                <select value={setupState.t2p1} onChange={(e) => handleSetupChange('t2p1', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none font-medium">
                  <option value="">Select Player 1</option>
                  {players.map(p => <option key={p.id} value={p.id} disabled={allSelectedPlayers.includes(p.id) && p.id !== setupState.t2p1}>{p.name} ({p.initials})</option>)}
                </select>
                <select value={setupState.t2p2} onChange={(e) => handleSetupChange('t2p2', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none font-medium">
                  <option value="">Select Player 2</option>
                  {players.map(p => <option key={p.id} value={p.id} disabled={allSelectedPlayers.includes(p.id) && p.id !== setupState.t2p2}>{p.name} ({p.initials})</option>)}
                </select>
              </div>
            </div>

            {/* Dealer Setup */}
            {isTeamsValid && (
              <div className="bg-white dark:bg-gray-800 p-5 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm animate-slide-up">
                <h3 className="font-black text-lg mb-4 dark:text-white">Starting Dealers</h3>
                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block mb-2">Round 1 Dealer</label>
                    <select value={d1} onChange={(e) => handleSetupChange('d1', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none font-medium">
                      {availableD1.map(pid => {
                        const p = players.find(x => x.id === pid);
                        return <option key={pid} value={pid}>{p?.name}</option>;
                      })}
                    </select>
                  </div>
                  {d1 && (
                    <div className="animate-slide-up">
                      <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block mb-2 flex items-center">
                        Round 2 Dealer <Info size={14} className="ml-1 text-gray-400" title="Must be from opposing team" />
                      </label>
                      <select value={d2} onChange={(e) => handleSetupChange('d2', e.target.value)} className="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none font-medium">
                        {availableD2.map(pid => {
                          const p = players.find(x => x.id === pid);
                          return <option key={pid} value={pid}>{p?.name}</option>;
                        })}
                      </select>
                    </div>
                  )}
                </div>
              </div>
            )}

            <button 
              onClick={handleStart} 
              disabled={!isReady}
              className={`w-full p-4 rounded-2xl font-black text-xl flex justify-center items-center transition-all active:scale-95 ${isReady ? 'bg-blue-600 text-white shadow-xl shadow-blue-200 dark:shadow-none hover:bg-blue-700' : 'bg-gray-200 text-gray-400 dark:bg-gray-700 dark:text-gray-500'}`}
            >
              Start Match <Play className="ml-2" fill="currentColor" />
            </button>
          </div>
        )}
      </div>
    );
  };

  const [pointModal, setPointModal] = useState({ open: false, roundIndex: -1, t1Score: '', t2Score: '' });

  // Keep the score sheet inside the area the on-screen keyboard leaves visible.
  // iOS shrinks/pans the visual viewport without resizing the page.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!pointModal.open || !vv) return;
    const root = document.documentElement;
    const sync = () => {
      root.style.setProperty('--visible-top', `${vv.offsetTop}px`);
      root.style.setProperty('--visible-height', `${vv.height}px`);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      root.style.removeProperty('--visible-top');
      root.style.removeProperty('--visible-height');
    };
  }, [pointModal.open]);

  const renderActiveGame = () => {
    const game = games.find(g => g.id === activeGameId);
    if (!game) return <div className="p-4 text-center text-gray-500">Loading game data...</div>;

    const rounds = game.rounds || [];
    const currentRoundNum = rounds.length + 1;
    
    // Calculate Totals
    const t1Total = rounds.reduce((s, r) => s + (r.t1Score || 0), 0);
    const t2Total = rounds.reduce((s, r) => s + (r.t2Score || 0), 0);
    
    const isGameOver = t1Total >= WIN_SCORE || t2Total >= WIN_SCORE || game.isCompleted;

    // Resolve Current Dealer based on auto-rotation
    const currentDealerId = calculateDealerId(currentRoundNum - 1, game.team1, game.team2, game.d1, game.d2);
    const currentDealer = players.find(p => p.id === currentDealerId);

    const getInitials = (teamIds) => teamIds.map(id => players.find(p => p.id === id)?.initials || '?').join(' & ');
    const t1Initials = getInitials(game.team1);
    const t2Initials = getInitials(game.team2);

    const handleSavePoints = () => {
      // Parse integers
      const t1Pts = parseInt(pointModal.t1Score, 10) || 0;
      const t2Pts = parseInt(pointModal.t2Score, 10) || 0;
      
      let newRounds = [...rounds];
      if (pointModal.roundIndex === -1) {
        newRounds.push({ 
          r: currentRoundNum, 
          dealerId: currentDealerId, 
          t1Score: t1Pts, 
          t2Score: t2Pts,
          // Device clock: Firestore doesn't allow serverTimestamp() inside arrays,
          // and this also gives the right time for rounds logged offline
          loggedAt: Timestamp.now()
        });
      } else {
        // Correcting a score keeps the original loggedAt
        newRounds[pointModal.roundIndex] = {
          ...newRounds[pointModal.roundIndex],
          t1Score: t1Pts,
          t2Score: t2Pts
        };
      }

      const newT1Total = newRounds.reduce((s, r) => s + r.t1Score, 0);
      const newT2Total = newRounds.reduce((s, r) => s + r.t2Score, 0);
      const newlyCompleted = newT1Total >= WIN_SCORE || newT2Total >= WIN_SCORE;

      saveInBackground(updateDoc(doc(db, GAMES_PATH, game.id), {
        rounds: newRounds,
        isCompleted: newlyCompleted
      }), "Error saving points:");
      setPointModal({ open: false, roundIndex: -1, t1Score: '', t2Score: '' });
    };

    const elo = getYearlyElo(games);
    const t1Styles = getScoreStyles(t1Total);
    const t2Styles = getScoreStyles(t2Total);

    return (
      <div className={`flex flex-col ${isOnline ? 'h-[95dvh]' : 'h-[calc(95dvh-2rem)]'} bg-gray-50 dark:bg-gray-900`}>
        {/* Top Navbar */}
        <div className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 p-4 sticky top-0 z-10 flex justify-between items-center shadow-sm">
           <button onClick={() => setView('landing')} className="p-2 -ml-2 text-gray-600 dark:text-gray-300 active:scale-95 bg-gray-100 dark:bg-gray-700 rounded-full"><Home size={20} /></button>
           <div className="text-center">
             <div className="text-xs font-black text-blue-600 dark:text-blue-400 uppercase tracking-widest">Round {currentRoundNum}</div>
             <div className="text-lg font-bold dark:text-white">Dealer: <span className="underline decoration-2 decoration-blue-500/30">{currentDealer?.name || 'Unknown'}</span></div>
           </div>
           <div className="w-10"></div>
        </div>

        {/* Scorecards */}
        <div className="flex-none flex p-4 gap-4 max-w-2xl mx-auto w-full">
          <div className={`flex-1 rounded-3xl p-5 flex flex-col items-center justify-center text-center shadow-sm border border-gray-100 dark:border-gray-700 relative overflow-hidden transition-colors ${t1Styles.bg}`}>
            <h3 className="text-2xl font-black text-gray-700 dark:text-gray-200 mb-2 leading-tight tracking-wide">{t1Initials}</h3>
            <span className={`text-6xl font-black mb-1 ${t1Styles.color} tracking-tighter`}>{t1Total}</span>
            <MatchElo elo={elo} game={game} team={1} />
            {t1Styles.handicap > 0 ? (
              <span className={`text-xs font-black px-3 py-1 mt-2 rounded-full bg-white/60 dark:bg-black/30 shadow-sm ${t1Styles.color}`}>
                Handicap: {t1Styles.handicap}
              </span>
            ) : <div className="h-6 mt-2"></div>}
          </div>
          
          <div className={`flex-1 rounded-3xl p-5 flex flex-col items-center justify-center text-center shadow-sm border border-gray-100 dark:border-gray-700 relative overflow-hidden transition-colors ${t2Styles.bg}`}>
            <h3 className="text-2xl font-black text-gray-700 dark:text-gray-200 mb-2 leading-tight tracking-wide">{t2Initials}</h3>
            <span className={`text-6xl font-black mb-1 ${t2Styles.color} tracking-tighter`}>{t2Total}</span>
            <MatchElo elo={elo} game={game} team={2} />
            {t2Styles.handicap > 0 ? (
              <span className={`text-xs font-black px-3 py-1 mt-2 rounded-full bg-white/60 dark:bg-black/30 shadow-sm ${t2Styles.color}`}>
                Handicap: {t2Styles.handicap}
              </span>
            ) : <div className="h-6 mt-2"></div>}
          </div>
        </div>

        {/* Win Banner Overlay */}
        {isGameOver && (
          <div className="mx-4 p-5 mb-4 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-2xl text-center shadow-lg flex flex-col items-center animate-slide-up max-w-2xl sm:mx-auto sm:w-full">
             <WinningCard size={40} className="mb-3 text-yellow-300 drop-shadow-md" />
             <h2 className="text-3xl font-black mb-2 tracking-tight">Canastra Match Over!</h2>
             <p className="text-xl font-bold mb-4 bg-white/20 px-4 py-1 rounded-lg">
               {t1Total > t2Total ? `${t1Initials} win!` : t1Total < t2Total ? `${t2Initials} win!` : 'It\'s a Tie!'}
             </p>
             <button onClick={() => setView('landing')} className="bg-white text-green-700 px-6 py-3 rounded-xl font-black shadow-sm active:scale-95">Back to Home</button>
          </div>
        )}

        {/* Play History Log */}
        <div className="flex-1 overflow-y-auto px-4 pb-4 max-w-2xl mx-auto w-full">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
            <table className="w-full text-center text-sm">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-700 border-b border-gray-200 dark:border-gray-600 text-xs uppercase tracking-widest text-gray-500 dark:text-gray-400 font-black">
                  <th className="py-4 px-2">Rnd</th>
                  <th className="py-4 px-2">Dlr</th>
                  <th className="py-4 px-2 text-blue-500">{t1Initials}</th>
                  <th className="py-4 px-2 text-emerald-500">{t2Initials}</th>
                  <th className="py-4 px-2"></th>
                </tr>
              </thead>
              <tbody>
                {rounds.map((r, idx) => {
                  const dInitials = players.find(p => p.id === r.dealerId)?.initials || '?';
                  return (
                    <tr key={idx} className="border-b border-gray-100 dark:border-gray-700 last:border-0 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors cursor-pointer active:bg-gray-100 dark:active:bg-gray-700"
                        onClick={() => setPointModal({ open: true, roundIndex: idx, t1Score: r.t1Score, t2Score: r.t2Score })}>
                      <td className="py-4 px-2 font-bold text-gray-500 dark:text-gray-300">{r.r}</td>
                      <td className="py-4 px-2 font-bold text-gray-400 bg-gray-50/50 dark:bg-gray-800/50">{dInitials}</td>
                      <td className="py-4 px-2 font-mono font-bold text-base dark:text-white">{r.t1Score}</td>
                      <td className="py-4 px-2 font-mono font-bold text-base dark:text-white">{r.t2Score}</td>
                      <td className="py-4 px-2 text-gray-300 dark:text-gray-500"><Pen size={16} /></td>
                    </tr>
                  );
                })}
                {rounds.length === 0 && (
                  <tr><td colSpan="5" className="py-8 text-gray-400 font-medium bg-gray-50/50 dark:bg-gray-800/50">No rounds recorded yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Record Points Button */}
        {!isGameOver && (
          <div className="p-4 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 pb-safe max-w-2xl mx-auto w-full">
             <button 
               onClick={() => setPointModal({ open: true, roundIndex: -1, t1Score: '', t2Score: '' })}
               className="w-full bg-blue-600 hover:bg-blue-700 text-white font-black text-xl p-5 rounded-2xl shadow-xl shadow-blue-200 dark:shadow-none flex items-center justify-center transition-all active:scale-95"
             >
               <RecordRound className="mr-2" size={24} /> Record Round {currentRoundNum}
             </button>
          </div>
        )}

        {/* Point Entry Modal */}
        {pointModal.open && (
          <div className="fixed inset-0 z-50 bg-gray-900/40 dark:bg-black/60 backdrop-blur-sm">
            {/* Anchored to the top on phones so the keyboard never covers it */}
            <div
              style={{ top: 'var(--visible-top, 0px)', height: 'var(--visible-height, 100%)' }}
              className="absolute inset-x-0 flex flex-col justify-start sm:justify-center items-center p-2 sm:p-4"
            >
             <div className="bg-white dark:bg-gray-800 w-full max-w-md max-h-full overflow-y-auto rounded-3xl p-4 sm:p-6 shadow-2xl animate-slide-up border border-gray-100 dark:border-gray-700">
                <div className="flex justify-between items-center mb-3">
                   <h3 className="text-xl font-black dark:text-white tracking-tight">
                     {pointModal.roundIndex === -1 ? `Round ${currentRoundNum} Points` : `Edit Round ${pointModal.roundIndex + 1}`}
                   </h3>
                   <button onClick={() => setPointModal({...pointModal, open: false})} aria-label="Close" className="p-2 bg-gray-100 dark:bg-gray-700 rounded-full active:scale-95"><X size={24} className="dark:text-white" /></button>
                </div>
                
                <div className="space-y-3 mb-3">
                  <div className="bg-blue-50/50 dark:bg-blue-900/10 p-2 pl-3 rounded-2xl flex items-center gap-2 border border-blue-100 dark:border-blue-900/30">
                    <label htmlFor="t1-score" className="w-24 shrink-0 text-lg leading-tight font-black text-blue-600 dark:text-blue-400">
                      {t1Initials}
                    </label>
                    <div className="flex flex-1 min-w-0 gap-2">
                      <button
                        type="button"
                        aria-label={`Toggle negative for ${t1Initials}`}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => setPointModal(prev => ({...prev, t1Score: toggleScoreSign(prev.t1Score)}))}
                        className={`w-14 shrink-0 text-3xl font-black rounded-xl transition-all active:scale-95 shadow-sm ${String(pointModal.t1Score).startsWith('-') ? 'bg-red-500 text-white' : 'bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-300'}`}
                      >
                        ±
                      </button>
                      <input
                        id="t1-score" type="text" inputMode="numeric" autoComplete="off"
                        value={pointModal.t1Score} onChange={e => setPointModal({...pointModal, t1Score: sanitizeScoreInput(e.target.value)})}
                        className="w-full min-w-0 text-3xl px-2 py-3 font-mono font-black bg-white dark:bg-gray-900 border-2 border-transparent focus:border-blue-500 rounded-xl outline-none dark:text-white transition-all text-center shadow-inner"
                        placeholder="0" autoFocus
                      />
                    </div>
                  </div>
                  <div className="bg-emerald-50/50 dark:bg-emerald-900/10 p-2 pl-3 rounded-2xl flex items-center gap-2 border border-emerald-100 dark:border-emerald-900/30">
                    <label htmlFor="t2-score" className="w-24 shrink-0 text-lg leading-tight font-black text-emerald-600 dark:text-emerald-400">
                      {t2Initials}
                    </label>
                    <div className="flex flex-1 min-w-0 gap-2">
                      <button
                        type="button"
                        aria-label={`Toggle negative for ${t2Initials}`}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => setPointModal(prev => ({...prev, t2Score: toggleScoreSign(prev.t2Score)}))}
                        className={`w-14 shrink-0 text-3xl font-black rounded-xl transition-all active:scale-95 shadow-sm ${String(pointModal.t2Score).startsWith('-') ? 'bg-red-500 text-white' : 'bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-300'}`}
                      >
                        ±
                      </button>
                      <input
                        id="t2-score" type="text" inputMode="numeric" autoComplete="off"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSavePoints();
                        }}
                        value={pointModal.t2Score} onChange={e => setPointModal({...pointModal, t2Score: sanitizeScoreInput(e.target.value)})}
                        className="w-full min-w-0 text-3xl px-2 py-3 font-mono font-black bg-white dark:bg-gray-900 border-2 border-transparent focus:border-emerald-500 rounded-xl outline-none dark:text-white transition-all text-center shadow-inner"
                        placeholder="0"
                      />
                    </div>
                  </div>
                </div>

                <button onClick={handleSavePoints} className="w-full bg-blue-600 text-white font-black text-xl p-4 rounded-2xl shadow-lg shadow-blue-200 dark:shadow-none hover:bg-blue-700 flex justify-center items-center active:scale-95 transition-all">
                  <Check className="mr-2" size={24} /> Save Points
                </button>
             </div>
            </div>
          </div>
        )}

      </div>
    );
  };

  if (authLoading) return <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 font-bold dark:text-white text-gray-500 text-xl tracking-tight animate-pulse">Loading Canastra Tracker...</div>;

  return (
    <div className="min-h-[100dvh] bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-sans selection:bg-blue-200">
      {!isOnline && (
        <div role="status" className="h-8 flex items-center justify-center gap-2 px-3 bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-100 text-xs font-semibold">
          <WifiOff size={14} className="shrink-0" />
          <span>Offline: changes are saved and will sync later</span>
        </div>
      )}
      {view === 'landing' && renderLanding()}
      {view === 'players' && renderPlayers()}
      {view === 'dashboard' && renderDashboard()}
      {view === 'player_details' && renderPlayerDetails()}
      {view === 'game_register' && renderGameRegister()}
      {view === 'match_details' && renderMatchDetails()}
      {view === 'new_game' && renderNewGame()}
      {view === 'active_game' && renderActiveGame()}
      
      <style dangerouslySetInnerHTML={{__html:`
        .pb-safe { padding-bottom: env(safe-area-inset-bottom, 1rem); }
        .animate-slide-up { animation: slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        @keyframes slideUp { from { transform: translateY(20px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
      `}} />
    </div>
  );
}