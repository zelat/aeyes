import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveStdioClient } from './auth';
import { ConfigError, loadConfig, type ClientConfig, type McpConfig } from './config';
import { startHttpServer } from './http';
import { Logger } from './logger';
import { buildToolDefinitions, discoverRoutes } from './router';
import { createMcpServer, type ToolRuntime } from './server';
import { UpstreamClient } from './upstream';

async function main(): Promise<void> {
  let config: McpConfig;
  try {
    config = loadConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `${JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'config_invalid', message })}\n`,
    );
    if (error instanceof ConfigError) process.exit(1);
    throw error;
  }

  const logger = new Logger({ level: config.logLevel, file: config.logFile });
  const discovered = discoverRoutes();
  const discovery = buildToolDefinitions(discovered, {
    exposeUnregistered: config.exposeUnregistered,
  });

  discovery.warnings.forEach((message) => logger.warn('route_discovery', { message }));
  logger.info('routes_discovered', {
    sourceFound: discovery.sourceFound,
    routes: discovery.routes.length,
    tools: discovery.tools.length,
    autoTools: discovery.tools.filter((tool) => tool.auto).length,
  });

  if (discovery.tools.length === 0) {
    logger.error('mcp_start_failed', { message: '未发现任何可暴露的 API 工具，请检查 server/index.ts 路由与服务配置' });
    process.exit(1);
  }

  const upstream = new UpstreamClient(config, logger);
  const runtime: ToolRuntime = {
    config,
    tools: discovery.tools,
    upstream,
    logger,
  };

  if (config.transport === 'stdio') {
    let client: ClientConfig;
    try {
      client = resolveStdioClient(config);
    } catch (error) {
      logger.error('stdio_client_invalid', {
        message: error instanceof Error ? error.message : String(error),
      });
      process.exit(1);
    }
    const server = createMcpServer(runtime, client);
    await server.connect(new StdioServerTransport());
    logger.info('mcp_ready', {
      transport: 'stdio',
      clientId: client.clientId,
      scopes: client.scopes,
      tools: discovery.tools.filter((tool) => tool.scopes.every((scope) => client.scopes.includes(scope))).length,
      upstream: config.apiBaseUrl,
    });
    const shutdown = () => {
      void server
        .close()
        .then(() => upstream.dispose())
        .finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  const handle = await startHttpServer(runtime);
  logger.info('mcp_ready', {
    transport: 'streamable-http',
    url: `http://${config.httpHost}:${config.httpPort}${config.httpPath}`,
    health: `http://${config.httpHost}:${config.httpPort}/health`,
    clients: config.clients.length,
    tools: discovery.tools.length,
    upstream: config.apiBaseUrl,
  });

  void upstream.checkHealth().then((health) => {
    if (health.ok) logger.info('upstream_health', health);
    else logger.warn('upstream_health', health);
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    logger.info('mcp_shutdown');
    void handle
      .close()
      .then(() => upstream.dispose())
      .catch((error) => logger.error('mcp_shutdown_failed', { message: String(error) }))
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', (reason) => {
  process.stderr.write(
    `${JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      event: 'unhandled_rejection',
      message: reason instanceof Error ? reason.message : String(reason),
    })}\n`,
  );
});

void main().catch((error) => {
  process.stderr.write(
    `${JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      event: 'mcp_crash',
      message: error instanceof Error ? error.stack ?? error.message : String(error),
    })}\n`,
  );
  process.exit(1);
});
