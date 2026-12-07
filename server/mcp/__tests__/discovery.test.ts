import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticateApiKey, hasAllScopes } from '../auth';
import { parseClients } from '../config';
import { buildToolDefinitions, discoverRoutes, type DiscoveredRoute } from '../router';

test('路由发现：现有接口全部纳入工具清单，危险接口被排除', () => {
  const routes = discoverRoutes();
  assert.ok(routes && routes.length >= 29, '应扫描到现有 API 路由');

  const result = buildToolDefinitions(routes, { exposeUnregistered: false });
  assert.equal(result.warnings.length, 0, `不应存在目录与源码不一致的告警：${result.warnings.join('; ')}`);
  assert.equal(result.tools.length, 27);

  const names = result.tools.map((tool) => tool.name);
  assert.ok(!names.includes('login'), '登录接口不应暴露给第三方 AI');
  assert.ok(!names.includes('reset_database'), '重置接口不应暴露给第三方 AI');
  assert.ok(names.includes('list_assets'));
  assert.ok(names.includes('create_vuln_task'));
});

test('路由发现：未登记路由可按配置自动生成工具', () => {
  const routes: DiscoveredRoute[] = [
    ...(discoverRoutes() ?? []),
    { method: 'GET', path: '/api/new-endpoint/:id' },
    { method: 'POST', path: '/api/new-endpoint' },
  ];

  const enabled = buildToolDefinitions(routes, { exposeUnregistered: true });
  const autoTools = enabled.tools.filter((tool) => tool.auto);
  assert.equal(autoTools.length, 2);

  const getTool = autoTools.find((tool) => tool.method === 'GET');
  const postTool = autoTools.find((tool) => tool.method === 'POST');
  assert.ok(getTool && postTool);
  assert.deepEqual(getTool.scopes, ['read']);
  assert.deepEqual(postTool.scopes, ['write']);
  assert.deepEqual(getTool.pathParams, ['id']);
  assert.ok(getTool.input.query, '自动工具应透传 query');
  assert.ok(postTool.input.body, '自动写工具应透传 body');

  const disabled = buildToolDefinitions(routes, { exposeUnregistered: false });
  assert.equal(disabled.tools.filter((tool) => tool.auto).length, 0);
  assert.ok(disabled.warnings.some((message) => message.includes('/api/new-endpoint')));
});

test('客户端密钥解析与权限范围校验', () => {
  const clients = parseClients('reader-key-0123456789abcdef:reader:read;ops-key-0123456789abcdef:ops:read,write,scan');
  assert.equal(clients.length, 2);
  assert.deepEqual(clients[0].scopes, ['read']);
  assert.deepEqual(clients[1].scopes, ['read', 'write', 'scan']);

  const reader = authenticateApiKey('reader-key-0123456789abcdef', clients);
  assert.ok(reader);
  assert.equal(reader.clientId, 'reader');
  assert.equal(hasAllScopes(reader, ['read']), true);
  assert.equal(hasAllScopes(reader, ['write']), false);

  assert.equal(authenticateApiKey('wrong-key-0123456789abcdef', clients), null);
  assert.throws(() => parseClients('short:client:read'), /过短/);
  assert.throws(() => parseClients('key-0123456789abcdef:client:unknown'), /权限范围/);
});
