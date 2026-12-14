import {test} from 'node:test';import assert from 'node:assert/strict';import {can,applyDemo} from '../public/access-demo.mjs';
test('student cannot approve own local request',()=>{assert.equal(applyDemo('pending','student','approve'),'pending')});
test('moderator can approve pending request',()=>{assert.equal(applyDemo('pending','moderator','approve'),'active')});
test('owner can graduate an active participant',()=>{assert.equal(applyDemo('active','owner','graduate'),'graduated')});
test('external cannot invite',()=>{assert.equal(can('external','invite'),false)});
test('graduated state cannot be reactivated in demo',()=>{assert.equal(applyDemo('graduated','owner','approve'),'graduated')});
