import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calendarWeek,wallDate,localValue,civilDate,validZone} from '../unified/site/calendar-zone.mjs';
test('selected zone, date rollover and UTC roundtrip',()=>{
 assert.equal(localValue('2026-12-17T19:00:00Z','Asia/Barnaul'),'2026-12-18T02:00');
 assert.equal(wallDate('2026-12-18T02:00','Asia/Barnaul').toISOString(),'2026-12-17T19:00:00.000Z');
 assert.equal(civilDate('2026-12-17T19:00:00Z','Asia/Barnaul').getUTCDate(),18);
 assert.equal(validZone('Invalid/Zone'),false);
});
test('DST calendar bounds and invalid civil times',()=>{
 const spring=calendarWeek('2026-03-08T12:00:00Z','America/New_York');
 assert.equal((spring.end-spring.start)/3600000,167);
 const fall=calendarWeek('2026-11-01T12:00:00Z','America/New_York');
 assert.equal((fall.end-fall.start)/3600000,169);
 assert.equal(Number.isNaN(+wallDate('2026-03-08T02:30','America/New_York')),true);
 assert.equal(Number.isNaN(+wallDate('2026-11-01T01:30','America/New_York')),true);
 assert.equal(wallDate('2026-12-18T08:15','Asia/Kathmandu').toISOString(),'2026-12-18T02:30:00.000Z');
});
