import { jwtVerify, type JWTPayload } from 'jose';

export type AadRole = 'admin' | 'analyst';

export interface AadClaims extends JWTPayload {
  oid?: string;
  tid?: string;
  sub?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
  upn?: string;
  roles?: string[] | string;
  groups?: string[] | string;
  scp?: string;
  azp?: string;
  nonce?: string;
  _claim_names?: Record<string, string>;
}

export interface AadRoleMapping {
  adminRoles: string[];
  analystRoles: string[];
  adminGroups: string[];
  analystGroups: string[];
  /** 配置后仅允许这些安全组内的用户登录 */
  allowedGroups: string[];
  /** 未命中任何规则时的默认角色；none 表示拒绝登录 */
  defaultRole: AadRole | 'none';
}

export interface AadVerifyOptions {
  issuer: string;
  audience: string;
  nonce: string;
  jwks: Parameters<typeof jwtVerify>[1];
  clockToleranceSec?: number;
  validateAccessToken?: boolean;
  accessTokenAudience?: string;
  accessTokenIssuer?: string;
}

export interface AadTokenSet {
  idClaims: AadClaims;
  accessClaims?: AadClaims;
}

export class AadTokenError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AadTokenError';
    this.code = code;
  }
}

function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/[,;\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: string }).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

/**
 * 校验 AAD 返回的 ID Token，并按需校验 Access Token。
 * 安全校验项：RS256 签名、issuer、audience、exp/nbf、nonce、azp。
 */
export async function verifyAadTokens(
  idToken: string,
  accessToken: string | undefined,
  options: AadVerifyOptions,
): Promise<AadTokenSet> {
  const clockTolerance = options.clockToleranceSec ?? 60;
  let idClaims: AadClaims;

  try {
    const { payload, protectedHeader } = await jwtVerify(idToken, options.jwks, {
      issuer: options.issuer,
      audience: options.audience,
      algorithms: ['RS256'],
      clockTolerance,
    });
    if (protectedHeader.alg !== 'RS256') {
      throw new AadTokenError('id_token_alg_invalid', 'ID Token 签名算法必须为 RS256');
    }
    idClaims = payload as AadClaims;
  } catch (error) {
    if (error instanceof AadTokenError) throw error;
    throw new AadTokenError('id_token_invalid', `ID Token 校验失败：${describe(error)}`);
  }

  if (!options.nonce) {
    throw new AadTokenError('nonce_missing', '登录请求缺少 nonce');
  }
  if (idClaims.nonce !== options.nonce) {
    throw new AadTokenError('nonce_mismatch', 'ID Token nonce 与登录请求不匹配');
  }
  if (idClaims.azp && idClaims.azp !== options.audience) {
    throw new AadTokenError('azp_mismatch', 'ID Token azp 与客户端 ID 不匹配');
  }
  if (!idClaims.oid && !idClaims.sub) {
    throw new AadTokenError('subject_missing', 'ID Token 缺少用户唯一标识 oid/sub');
  }

  let accessClaims: AadClaims | undefined;
  if (options.validateAccessToken !== false) {
    if (!accessToken) {
      throw new AadTokenError('access_token_missing', '未返回 Access Token，无法完成令牌校验');
    }

    const issuer =
      options.accessTokenIssuer ||
      (idClaims.tid ? `https://sts.windows.net/${idClaims.tid}/` : '');
    if (!issuer) {
      throw new AadTokenError('access_token_issuer_missing', '无法确定 Access Token 的 issuer');
    }

    try {
      const { payload } = await jwtVerify(accessToken, options.jwks, {
        issuer,
        audience: options.accessTokenAudience || 'https://graph.microsoft.com',
        algorithms: ['RS256'],
        clockTolerance,
      });
      accessClaims = payload as AadClaims;
    } catch (error) {
      throw new AadTokenError('access_token_invalid', `Access Token 校验失败：${describe(error)}`);
    }
  }

  return { idClaims, accessClaims };
}

function matches(expected: string[], actual: Set<string>): boolean {
  return expected.some((item) => actual.has(item.toLowerCase()));
}

/**
 * 将 AAD 应用角色 / 安全组映射为系统角色。
 * 返回 null 表示用户不在允许范围内，应拒绝登录。
 */
export function resolveAadRole(claims: AadClaims, mapping: AadRoleMapping): AadRole | null {
  const roles = new Set(asList(claims.roles).map((item) => item.toLowerCase()));
  const groups = new Set(asList(claims.groups).map((item) => item.toLowerCase()));

  if (mapping.allowedGroups.length > 0 && !matches(mapping.allowedGroups, groups)) {
    return null;
  }
  if (matches(mapping.adminRoles, roles) || matches(mapping.adminGroups, groups)) {
    return 'admin';
  }
  if (matches(mapping.analystRoles, roles) || matches(mapping.analystGroups, groups)) {
    return 'analyst';
  }
  return mapping.defaultRole === 'none' ? null : mapping.defaultRole;
}

export interface AadIdentity {
  oid: string;
  tid: string;
  username: string;
  name: string;
  email?: string;
}

/** 从已验证的 ID Token claims 中提取本地用户身份信息 */
export function readAadIdentity(claims: AadClaims): AadIdentity {
  const oid = String(claims.oid ?? claims.sub ?? '').trim();
  const tid = String(claims.tid ?? '').trim();
  const email = String(claims.email ?? claims.preferred_username ?? claims.upn ?? '').trim() || undefined;
  const username = email || `aad-${oid.slice(0, 12)}`;
  const name = String(claims.name ?? '').trim() || username;

  if (!oid) throw new AadTokenError('subject_missing', 'ID Token 缺少用户唯一标识');
  return { oid, tid, username, name, email };
}

/** 判断是否存在组声明超限（需要 Graph 查询组信息） */
export function hasGroupOverage(claims: AadClaims): boolean {
  return Boolean(claims._claim_names?.groups);
}
