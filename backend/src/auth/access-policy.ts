import { createParamDecorator, ExecutionContext, Type } from '@nestjs/common';
import { Request } from 'express';
import { CurrentAccount } from './account.repository';
import { AccountRole } from './account-role';

export const ACCESS_POLICY = Symbol('accessPolicy');
export const SERVER_ACCOUNT = Symbol('serverAccount');
export const PROTECTED_REQUEST = Symbol('protectedRequest');
export type AccessRequest = Request & {
  [SERVER_ACCOUNT]?: CurrentAccount;
  [PROTECTED_REQUEST]?: boolean;
};

/** Implement as an injectable provider. Validate lookup keys and read ownership on the server. */
export abstract class OwnershipResolver {
  abstract resolve(request: Request, principal: Readonly<CurrentAccount>): Promise<string | null>;
}

export type AccessRule =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'roles'; roles: readonly AccountRole[] }
  | { kind: 'ownership'; namespace: 'account' | 'member'; resolver: Type<OwnershipResolver> };

// Keep all declarations at each level so conflicting decorators fail closed.
function declare(rule: AccessRule): ClassDecorator & MethodDecorator {
  return (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    const subject = descriptor?.value ?? target;
    const previous = Reflect.getOwnMetadata(ACCESS_POLICY, subject) ?? [];
    Reflect.defineMetadata(ACCESS_POLICY, [...previous, rule], subject);
  };
}

export const Public = () => declare({ kind: 'public' });
export const Authenticated = () => declare({ kind: 'authenticated' });
export const Roles = (...roles: AccountRole[]) => declare({ kind: 'roles', roles });
export const OwnedBy = (namespace: 'account' | 'member', resolver: Type<OwnershipResolver>) =>
  declare({ kind: 'ownership', namespace, resolver });

/** Only the global guard writes this symbol; body/query/request.user are never principals. */
export const Principal = createParamDecorator((_data: unknown, context: ExecutionContext): CurrentAccount =>
  context.switchToHttp().getRequest<AccessRequest>()[SERVER_ACCOUNT]!);
