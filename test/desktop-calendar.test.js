'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { calendarPage } = require('../desktop/dashboard/calendar');

test('the calendar fills gaps on local date keys and aligns Monday across leap day and DST', () => {
  const data = calendarPage({ dates: [
    { key: '2024-03-10', tokens: 400 }, { key: '2024-02-28', tokens: 25 },
    { key: 'unknown', tokens: 99999 }, { key: '2024-02-31', tokens: 88888 },
  ], filters: { from: '2024-02-28' }, today: '2024-03-11', measure: 'tokens' }, 600);
  assert.equal(data.days.length, 13);
  assert.equal(data.weeks, 3);
  assert.equal(data.days[0].level, 1);
  assert.equal(data.days[1].key, '2024-02-29');
  assert.equal(data.days[1].active, false);
  assert.equal(data.days[1].level, 0);
  assert.equal(data.days.at(-2).level, 4);
  assert.equal(data.days.at(-2).weekday, 6);
  assert.equal(data.days.at(-1).weekday, 0);
  assert.equal(data.days.at(-1).key, '2024-03-11');
});

test('wide and narrow pages cover all dates once with the same color scale and no merged days', () => {
  const dates = [
    { key: '2024-01-01', tokens: 400 }, { key: '2025-05-01', tokens: 100 }, { key: '2026-03-18', tokens: 100 },
  ];
  const options = { dates, filters: {}, measure: 'tokens' };
  for (const width of [280, 1420]) {
    const current = calendarPage(options, width);
    assert.ok(current.pages > 1);
    assert.ok(current.weeks <= (width === 280 ? 18 : 53));
    assert.equal(current.days.at(-1).key, dates.at(-1).key);
    const all = [];
    for (let i = current.pages - 1; i >= 0; i--) all.push(...calendarPage(options, width, i).days);
    assert.equal(all[0].key, dates[0].key);
    for (let i = 1; i < all.length; i++) assert.equal(all[i].ms - all[i - 1].ms, 86400000);
    assert.deepEqual(all.filter(day => day.active).map(day => day.level), [4, 2, 2]);
    assert.equal(calendarPage(options, width, 1000).page, current.pages - 1);
  }
});

test('the calendar retains partial prices only for cost and respects inclusive date filters', () => {
  const options = { dates: [
    { key: '2026-05-31', requests: 800, usd: 10 },
    { key: '2026-06-01', requests: 15, usd: 0, partial: true },
    { key: '2026-06-02', requests: 60, usd: 0.001, partial: true },
    { key: '2026-06-03', requests: 8400, usd: 18 },
  ], filters: { from: '2026-06-01', to: '2026-06-02' } };
  const cost = calendarPage({ ...options, measure: 'usd' }, 300);
  assert.deepEqual(cost.days.map(day => [day.value, day.level, day.partial]), [[0, 0, true], [0.001, 4, true]]);
  const counts = calendarPage({ ...options, measure: 'requests' }, 300);
  assert.deepEqual(counts.days.map(day => [day.value, day.level, day.partial]), [[15, 2, false], [60, 4, false]]);
});

test('unknown dates and invalid or empty selections yield the dashboard empty state', () => {
  const dates = [{ key: '2026-05-02', tokens: 42 }];
  for (const filters of [{ from: '2026-05-03', to: '2026-05-01' }, { from: '2026-05-03' }, { to: '2026-02-30' }]) {
    assert.equal(calendarPage({ dates, filters, measure: 'tokens' }, 600), null);
  }
  assert.equal(calendarPage({ dates: [{ key: 'unknown', tokens: 99 }], measure: 'tokens' }, 600), null);
});
