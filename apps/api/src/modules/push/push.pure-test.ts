/**
 * Web Push 正文的纯单测。
 *
 * 为什么值得单独立一条：这个 bug 在**真机上才能发现**，
 * 表现是"点通知永远跳到 /notices"，而且不报错 —— 属于最难排查的一类。
 * 起因是服务端发 `path`、Service Worker 读 `url`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWebPushBody } from './push.service';
import { isKnownPushEndpoint } from './push.dto';

test('正文的落点字段是 url（sw.js 的唯一契约）', () => {
  const body = JSON.parse(buildWebPushBody({ title: 'T', body: 'B', path: '/signup' }));
  assert.equal(body.url, '/signup', 'sw.js 读的是 url，缺了就会跳默认页');
  assert.equal(body.path, undefined, 'path 已删除：字段只留一个，避免再次错配');
  assert.equal(body.title, 'T');
  assert.equal(body.body, 'B');
  assert.equal(body.kind, 'notice');
});

test('没有 path 时 url 退化为根路径，不是 undefined', () => {
  const body = JSON.parse(buildWebPushBody({ title: 'T', body: 'B' }));
  assert.equal(body.url, '/');
});

test('kind 透传，便于客户端分流', () => {
  const body = JSON.parse(buildWebPushBody({ title: 'T', body: 'B', kind: 'checkin.opened' }));
  assert.equal(body.kind, 'checkin.opened');
});

test('Web Push 只接受厂商网关的标准 HTTPS 地址', () => {
  assert.equal(isKnownPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(isKnownPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'), true);
  assert.equal(isKnownPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=abc'), true);
  assert.equal(isKnownPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isKnownPushEndpoint('https://127.0.0.1/internal'), false);
  assert.equal(isKnownPushEndpoint('https://fcm.googleapis.com.evil.example/fcm'), false);
  assert.equal(isKnownPushEndpoint('https://fcm.googleapis.com:8443/fcm'), false);
  assert.equal(isKnownPushEndpoint('https://user:pass@fcm.googleapis.com/fcm'), false);
  // WNS 只信任 wns<n>-<region>.notify.windows.com 一层子域，不再接受任意多级/伪造子域
  assert.equal(isKnownPushEndpoint('https://evil.wns2-par02p.notify.windows.com/w/?token=abc'), false);
  assert.equal(isKnownPushEndpoint('https://notify.windows.com/w/?token=abc'), false);
  assert.equal(isKnownPushEndpoint('https://notify.windows.com.evil.example/w'), false);
});
