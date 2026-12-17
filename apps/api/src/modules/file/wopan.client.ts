import { Injectable, Logger } from '@nestjs/common';
import { readFileSync, createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { URL } from 'node:url';

/**
 * 联通云盘（wopan）客户端。
 *
 * 旧站通过内嵌 wopan 的两条本地端口访问云盘：
 *   5321  WebDAV 代理（读写中转，服务端走这条）
 *   5322  直连服务（GET 直接返回 302 + 联通 CDN 地址）
 *
 * 我们的用法：
 *   - 上传：把大文件 PUT 到 5321，成功后删本机副本
 *   - 下载：向 5322 发 GET 拿 Location，再原样 302 给浏览器
 *           —— 浏览器直连联通 CDN，流量不过我们的机器
 *
 * 认证走 internal.json（wopan 启动时生成的内部口令），不是联通账号密码。
 */

const DAV_URL = (process.env.WOPAN_DAV_URL ?? 'http://127.0.0.1:5321').replace(/\/+$/, '');
const DIRECT_URL = (process.env.WOPAN_DIRECT_URL ?? 'http://127.0.0.1:5322').replace(/\/+$/, '');
const INTERNAL_JSON = process.env.WOPAN_INTERNAL_JSON ?? '/opt/drive/data/wopan/internal.json';
/** 云盘上的根目录，ClassPlus 的文件都放这下面，避免和旧站的目录混在一起 */
const CLOUD_ROOT = process.env.WOPAN_ROOT ?? '/班级文件/ClassPlus';

export type WopanStatus = 'off' | 'ready';

@Injectable()
export class WopanClient {
  private readonly logger = new Logger('Wopan');
  private cred: { user: string; password: string } | null = null;
  private credLoadedAt = 0;

  get enabled(): boolean {
    return (process.env.WOPAN_ENABLED ?? 'false').toLowerCase() === 'true';
  }

  /** 内部口令有有效期风险就重读一次（wopan 重启会重新生成） */
  private credentials(): { user: string; password: string } | null {
    const now = Date.now();
    if (this.cred && now - this.credLoadedAt < 60_000) return this.cred;
    try {
      const raw = JSON.parse(readFileSync(INTERNAL_JSON, 'utf8')) as { user?: string; password?: string };
      if (raw.user && raw.password) {
        this.cred = { user: raw.user, password: raw.password };
        this.credLoadedAt = now;
        return this.cred;
      }
    } catch {
      this.cred = null;
    }
    return this.cred;
  }

  private authHeader(): string | null {
    const c = this.credentials();
    if (!c) return null;
    return 'Basic ' + Buffer.from(`${c.user}:${c.password}`).toString('base64');
  }

  /** 云盘上这个文件的完整路径 */
  remotePath(classCode: string, space: string, relPath: string): string {
    return `${CLOUD_ROOT}/${classCode}/${space}/${relPath}`.replace(/\/{2,}/g, '/');
  }

  /** 把本地文件 PUT 到云盘。成功返回云盘路径；失败返回 null（调用方保持本地存储）。 */
  async upload(localFile: string, remote: string): Promise<string | null> {
    if (!this.enabled) return null;
    const auth = this.authHeader();
    if (!auth) {
      this.logger.warn('wopan 内部口令不可用，跳过上云');
      return null;
    }
    let size: number;
    try {
      size = (await stat(localFile)).size;
    } catch {
      return null;
    }

    // WebDAV 的 PUT 不会自动建中间目录，必须先逐级 MKCOL
    await this.ensureRemoteDir(remote, auth);

    const ok = await this.putStream(localFile, size, remote, auth);
    if (!ok) {
      this.logger.warn(`上云失败，保留本地副本: ${remote}`);
      return null;
    }
    return remote;
  }

  /** 逐级 MKCOL 建目录；405/409 表示已存在，忽略 */
  private async ensureRemoteDir(remote: string, auth: string): Promise<void> {
    const dir = remote.slice(0, remote.lastIndexOf('/'));
    if (!dir) return;
    let cur = '';
    for (const seg of dir.split('/').filter(Boolean)) {
      cur += '/' + seg;
      await this.mkcol(cur, auth);
    }
  }

  private mkcol(dir: string, auth: string): Promise<boolean> {
    return new Promise((resolve) => {
      let url: URL;
      try {
        url = new URL(DAV_URL + dir.split('/').map(encodeURIComponent).join('/') + '/');
      } catch {
        return resolve(false);
      }
      const mod = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = mod(url, { method: 'MKCOL', headers: { Authorization: auth }, timeout: 15_000 }, (res) => {
        res.resume();
        // 201 新建成功；405/409 已存在都算 OK
        resolve([200, 201, 204, 405, 409].includes(res.statusCode ?? 0));
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.end();
    });
  }

  private putStream(localFile: string, size: number, remote: string, auth: string): Promise<boolean> {
    return new Promise((resolve) => {
      let url: URL;
      try {
        url = new URL(DAV_URL + remote.split('/').map(encodeURIComponent).join('/'));
      } catch {
        return resolve(false);
      }
      const mod = url.protocol === 'https:' ? httpsRequest : httpRequest;
      let settled = false;
      let req: ReturnType<typeof httpRequest> | null = null;
      const rs = createReadStream(localFile);
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        // 响应失败/客户端断流时，源文件流若不销毁会一直占着文件描述符
        if (!rs.destroyed) rs.destroy();
        if (!ok && req && !req.destroyed) req.destroy();
        resolve(ok);
      };
      req = mod(
        url,
        {
          method: 'PUT',
          headers: { Authorization: auth, 'Content-Length': String(size), 'Content-Type': 'application/octet-stream' },
          timeout: 120_000,
        },
        (res) => {
          res.resume();
          // 201 Created / 204 No Content 都算成功；目录已存在时 409 由调用方重试
          finish(res.statusCode === 201 || res.statusCode === 204 || res.statusCode === 200);
        },
      );
      req.on('error', () => finish(false));
      req.on('timeout', () => finish(false));
      rs.on('error', () => finish(false));
      rs.pipe(req);
    });
  }

  /**
   * 拿云盘直链。
   *
   * 5322 这个端口收到 GET 会直接回 302 + 联通 CDN 地址，我们只取那个 Location，
   * 再把它 302 给浏览器 —— 这样下载流量完全不过我们的服务器。
   */
  async directLink(remote: string): Promise<string | null> {
    if (!this.enabled) return null;
    const auth = this.authHeader();
    if (!auth) return null;

    return new Promise((resolve) => {
      let url: URL;
      try {
        url = new URL(DIRECT_URL + remote.split('/').map(encodeURIComponent).join('/'));
      } catch {
        return resolve(null);
      }
      const mod = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = mod(url, { method: 'GET', headers: { Authorization: auth }, timeout: 15_000 }, (res) => {
        const loc = res.headers.location;
        res.resume();
        const code = res.statusCode ?? 0;
        resolve(code >= 300 && code < 400 && typeof loc === 'string' && loc ? loc : null);
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.end();
    });
  }

  /** 删云盘副本（本地软删时同步） */
  async remove(remote: string): Promise<boolean> {
    if (!this.enabled) return false;
    const auth = this.authHeader();
    if (!auth) return false;
    return new Promise((resolve) => {
      let url: URL;
      try {
        url = new URL(DAV_URL + remote.split('/').map(encodeURIComponent).join('/'));
      } catch {
        return resolve(false);
      }
      const mod = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = mod(url, { method: 'DELETE', headers: { Authorization: auth }, timeout: 30_000 }, (res) => {
        res.resume();
        resolve(res.statusCode === 204 || res.statusCode === 200 || res.statusCode === 404);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.end();
    });
  }
}
