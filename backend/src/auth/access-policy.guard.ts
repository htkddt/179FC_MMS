import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { Response } from 'express';
import { AuthService } from './auth.service';
import { isAccountRole } from './account-role';
import { forbidden, unauthenticated } from './auth.errors';
import {
  ACCESS_POLICY, AccessRequest, AccessRule, OwnershipResolver,
  PROTECTED_REQUEST, SERVER_ACCOUNT,
} from './access-policy';

function validPolicy(value: unknown): value is AccessRule[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) return false;
  if (value.some(rule => !rule || typeof rule !== 'object')) return false;
  const bases = value.filter(rule => ['public', 'authenticated', 'roles'].includes(rule.kind));
  const owners = value.filter(rule => rule.kind === 'ownership');
  if (bases.length !== 1 || bases.length + owners.length !== value.length) return false;
  if (owners.length && bases[0].kind !== 'roles') return false;
  if (bases[0].kind === 'roles' && (!Array.isArray(bases[0].roles) ||
      !bases[0].roles.length || !bases[0].roles.every(isAccountRole))) return false;
  return owners.every(rule => ['account', 'member'].includes(rule.namespace) && typeof rule.resolver === 'function');
}

@Injectable()
export class AccessPolicyGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
    private readonly modules: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    // Even explicitly undefined method metadata overrides a controller policy and denies access.
    const subject = Reflect.hasMetadata(ACCESS_POLICY, handler) ? handler : context.getClass();
    const policy: unknown = this.reflector.get(ACCESS_POLICY, subject);
    const valid = validPolicy(policy);
    if (valid && policy.length === 1 && policy[0].kind === 'public') return true;

    const request = context.switchToHttp().getRequest<AccessRequest>();
    request[PROTECTED_REQUEST] = true;
    context.switchToHttp().getResponse<Response>().setHeader('Cache-Control', 'no-store');
    const account = await this.auth.currentAccount(request.headers.authorization);
    if (!isAccountRole(account.role)) throw unauthenticated();
    request[SERVER_ACCOUNT] = Object.freeze(account);
    if (!valid) throw forbidden();

    const roles = policy.find(rule => rule.kind === 'roles');
    if (roles?.kind === 'roles' && !roles.roles.includes(account.role)) throw forbidden();
    const owner = policy.find(rule => rule.kind === 'ownership');
    if (owner?.kind === 'ownership') {
      let resolver: OwnershipResolver;
      try {
        resolver = this.modules.get(owner.resolver, { strict: false });
      } catch {
        throw forbidden();
      }
      if (!resolver || typeof resolver.resolve !== 'function') throw forbidden();
      const actual = await resolver.resolve(request, account);
      const expected = owner.namespace === 'account' ? account.id : account.memberId;
      if (typeof actual !== 'string' || !actual || actual !== expected) throw forbidden();
    }
    return true;
  }
}
