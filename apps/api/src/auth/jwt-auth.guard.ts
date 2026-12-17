import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC, REQUIRED_ROLE } from '../common/auth.decorators';
import { AuthService } from './auth.service';
import { applyViewAs } from './view-as';
import { roleRank } from '@classplus/shared';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException({ code: 'no_token', message: '未登录' });
    }
    let payload: { sub: string; sno: string; aid?: string };
    try {
      /**
       * 显式固定算法与 issuer（安全审查 L4）。
       *
       * HS256 下当前不会被 alg 混淆攻击（Node 拒绝 `none`），
       * 但一旦将来把密钥换成非对称，不固定算法就是真洞。
       * 显式写死成本为零，先堵住这条路。
       */
      payload = await this.jwt.verifyAsync(header.slice(7), {
        algorithms: ['HS256'],
        issuer: 'classplus',
      });
    } catch {
      throw new UnauthorizedException({ code: 'bad_token', message: '登录状态无效，请重新登录' });
    }

    /**
     * `sub` 必须是正整数（安全审查 L3）。
     *
     * `BigInt('abc')` 会抛 `SyntaxError`，而它不在上面的 try 里 ——
     * 结果是一个畸形 token 让接口返回 500 而不是 401，
     * 既泄漏"这个字段被拿去转 BigInt"的实现细节，也给探测留下噪声源。
     */
    let personId: bigint;
    let accountId: bigint;
    try {
      personId = BigInt(payload.sub);
      accountId = BigInt(payload.aid ?? '');
      if (personId <= 0n || accountId <= 0n) throw new Error('non-positive');
    } catch {
      throw new UnauthorizedException({ code: 'bad_token', message: '登录状态无效，请重新登录' });
    }

    // `aid` 对应 Account 被停用/改绑后，既有 access token 立即失效
    if (!(await this.auth.isAccessAccountValid(personId, accountId))) {
      throw new UnauthorizedException({ code: 'bad_token', message: '登录状态无效，请重新登录' });
    }

    const authCtx = await this.auth.buildContext(personId);
    if (authCtx.user.status === 'left' || authCtx.user.status === 'suspended') {
      throw new ForbiddenException({ code: 'inactive', message: '账号已停用' });
    }
    // 身份切换（只能降不能升）：见 view-as.ts
    const effective = applyViewAs(authCtx, req.headers['x-view-as'] as string | undefined);
    req.auth = effective;

    /**
     * 降权预览的作用域**在守卫层统一收住**，不依赖 `@RequireRole`。
     *
     * ## 为什么必须放在这里（2026-12-09 安全审查 H1 补正）
     *
     * 第一版把这段检查写在了 `if (need)` 块内部 —— 只有挂了
     * `@RequireRole` 的端点才生效。而 `/score/ledger`、`/leaves`、
     * `/notices` 这些**不带 `@RequireRole`、靠 service 自己判权**的端点
     * 直接绕过去了（实测平台管理员发 `X-View-As: A班:class_officer`
     * 仍能读 B 班数据）。
     *
     * 降权是一个**全局姿态**：既然选了"以 A 班某角色预览"，
     * 就不该再能碰到别的班。所以只要请求带目标班且与降权班不一致，
     * 一律 403 —— 与端点有没有装饰器无关。
     */
    const viewAsApplied = effective.viewAsApplied;
    const targetClass = (req.params?.slug || req.query?.classCode) as string | undefined;
    if (viewAsApplied && targetClass && targetClass !== viewAsApplied.slug) {
      throw new ForbiddenException({
        code: 'view_as_scope',
        message: '降权预览只能操作目标班级',
      });
    }

    const need = this.reflector.getAllAndOverride<string>(REQUIRED_ROLE, [ctx.getHandler(), ctx.getClass()]);
    if (need) {
      /**
       * 目标班级**只从 params / query 取，不读 body**（安全审查 C2）。
       *
       * ## 原来为什么错
       *
       * 守卫的优先级是 `params → query → body`，而 service 侧普遍是
       * `body → query`（`file.controller` 只读 body，`timetable` 是
       * `dto.classCode ?? query.classCode`）。两边读的不是同一个值：
       *
       *   · 对 body-only 端点（如 `PUT /files/acl`），守卫拿到的
       *     `slug` 恒为 `undefined` → 退回 `globalRank`，
       *     per-class 判定完全失效，等于没有守。
       *   · 更糟的是可以**明示伪造**：query 带自己班的 `classCode` 骗守卫
       *     算出高 rank，body 里带别人的班让 service 去执行。
       *
       * 现在去掉 body 分支，两种利用路径一起关闭。
       * 配合的约定：班级域端点的目标班只走 query（或 params），
       * 不要放在 body 里 —— `dto` 侧已逐步加 `.strict()` 收敛。
       */
      const slug = (req.params?.slug || req.query?.classCode) as string | undefined;
      // 用**降权后**的上下文判角色，否则降成同学后 @RequireRole('class_officer') 仍然放行
      const rankOf = (w: { role: string }) => roleRank(w.role);
      const globalRank = Math.max(
        ...effective.workspaces.map(rankOf),
        effective.platform ? 6 : 0,
      );
      /**
       * 带班级参数的请求必须按**那个班**的角色判，不能取全局最大值。
       *
       * 原来是 `Math.max(全局最高, 目标班角色)` —— 目标班的低角色被全局高角色顶掉，
       * 于是 A 班班长可以拿 A 班的 class_admin 去改 B 班的文件夹权限
       * （`PUT /files/acl {classCode:'B班'}`），也能把归档写进 B 班的班务区。
       * `timetable.controller` 的注释早就写了「守卫只能判『任意工作区角色』，
       * 真正的班级范围在 Service 里再核一次」—— 这里直接把守卫修对，
       * 不必每个 service 各写一遍。
       *
       * 不能因角色名叫 `cross_class_admin` 就退回全局判定：该授权按 class
       * 逐行发放（`grant_role.scope_type = 'class'`），只覆盖被授权的班。
       * 平台管理员的全局能力由 `platform` 标志和其全部工作区表达，不需要
       * 在这里绕过目标班收窄。
       */
      const scopedRank = slug
        ? Math.max(
            0,
            ...effective.workspaces
              .filter((w) => w.slug === slug || (w as { code?: string }).code === slug)
              .map(rankOf),
          )
        : globalRank;

      /**
       * 降权态：范围必须**钉死在降权目标班**（安全审查 H1）。
       * 上层 `applyViewAs` 已只保留目标班，守卫仍独立按目标班判权，不依赖
       * 上下文形状，避免服务层/后续改动残留的全局身份被放大回 5。
       *
       * ## 原来的漏洞
       *
       * 原实现只取降权目标班的角色，却**完全不看这次请求作用于哪个班**：
       *
       *   A 班班长发 `X-View-As: A班:class_officer` + `?classCode=B班`
       *   → rank = 2（班委），而正常路径下 `scopedRank(B) = 1`（学生）→ 应被拒。
       *
       * 于是 `view-as` 从「降权预览」变成了「跨班提权开关」：
       * 所有 `@RequireRole('class_officer')` 的 B 班端点全部放行。
       * `loginPolicy` 里"只能降不能升"的校验是对的，错在**消费方式** ——
       * 降权后没有把作用域一并锁住。
       *
       * 现在的规则：
       *   · 带目标班的请求 → 必须与降权班一致，否则直接 403
       *   · 不带目标班的全局端点 → 降权态下一律按 0（guest）处理，
       *     因为"全局"视角在降权预览里本来就该消失
       */
      const viewAs = effective.viewAsApplied;
      let rank: number;
      if (viewAs) {
        // 作用域已在上方统一收口，这里只算 rank
        rank = slug
          ? rankOf(
              effective.workspaces.find((w) => w.slug === viewAs.slug) ?? { role: viewAs.role },
            )
          : 0;
      } else {
        // 平台管理员本来就有全局身份；跨班授权则只覆盖被授权的具体班级
        rank = effective.platform || !slug ? globalRank : scopedRank;
      }
      if (rank < roleRank(need)) {
        throw new ForbiddenException({ code: 'insufficient_role', message: '权限不足' });
      }
    }
    return true;
  }
}
