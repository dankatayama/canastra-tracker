// One-time backfill: estimated times for rounds logged before loggedAt existed.
// Reconstructed from Firestore's write metrics; accurate to about 3 minutes.
// Safe to delete once it has been run.
const DAY = (d) => `2026-12-${d}`;
const at = (d, time) => new Date(`${DAY(d)}T${time}:00+01:00`); // Italy time

const MATCHES = [
  [20, '19:45', ['19:52', '19:57', '20:17', '20:22', '20:32', '20:42', '20:57']],
  [21, '11:14', ['11:47', '11:52', '12:07', '12:17', '12:32', '12:42', '13:02']],
  [21, '13:04', ['13:12', '13:27', '13:37', '13:47', '13:57', '14:07', '14:22']],
  [22, '10:13', ['10:17', '10:37', '10:47', '11:02', '11:07', '11:27', '11:37', '11:42', '11:57']],
  [22, '19:12', ['19:22', '19:42', '20:02', '20:17', '20:32', '20:52']],
  [22, '22:24', ['22:27', '22:32', '22:47', '23:02', '23:12', '23:22']],
  [23, '19:33', ['19:42', '19:52', '20:02', '20:12', '20:22', '21:17', '21:32', '21:37']],
  [23, '21:43', ['21:47', '22:02', '22:12', '22:27', '22:47', '23:02', '23:22']],
].map(([d, start, times]) => ({ start: at(d, start), times: times.map(t => at(d, t)) }));

const minute = (ms) => Math.floor(ms / 60000);

// Matches still waiting for times. A match is only included when its start
// minute and number of rounds agree and none of its rounds has a time yet.
export const getPendingBackfill = (games) => MATCHES.flatMap(({ start, times }) => {
  const game = games.find(g => g.createdAt && minute(g.createdAt.toMillis()) === minute(start.getTime()));
  if (!game || game.rounds?.length !== times.length || game.rounds.some(r => r.loggedAt)) return [];
  return [{ game, times }];
});
