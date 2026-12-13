import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Response } from 'express';
import { AccessRequest, PROTECTED_REQUEST } from './access-policy';

export class AuthError extends HttpException {
  constructor(status: number, code: string, message: string) {
    super({ statusCode: status, code, message }, status);
  }
}

export const invalidCredentials = () => new AuthError(
  401, 'INVALID_CREDENTIALS', 'Email or username, or password is incorrect.',
);
export const unauthenticated = () => new AuthError(
  401, 'UNAUTHENTICATED', 'Please sign in to continue.',
);
export const forbidden = () => new AuthError(
  403, 'FORBIDDEN', 'You do not have permission to perform this action.',
);
export const authUnavailable = () => new AuthError(
  503, 'AUTH_UNAVAILABLE', 'Sign-in is temporarily unavailable. Try again.',
);

/** Never serialize validation input, driver errors, tokens or unexpected exceptions. */
@Catch()
export class AuthExceptionFilter extends BaseExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<AccessRequest>();
    const path = request.path;
    const authPath = /^\/(?:api\/)?v1\/auth(?:\/|$)/i.test(path);
    if (!request[PROTECTED_REQUEST] && !(error instanceof AuthError) && !authPath) {
      super.catch(error, host);
      return;
    }
    const response = host.switchToHttp().getResponse<Response>();
    const oversizedBody = error !== null && typeof error === 'object' &&
      'type' in error && error.type === 'entity.too.large';
    const validationMessage = authPath ? 'Check your sign-in details.' : 'Check your request details.';
    const safe = error instanceof AuthError ? error
      : error instanceof HttpException && error.getStatus() === 403
        ? forbidden()
        : error instanceof HttpException && error.getStatus() === 401
          ? unauthenticated()
          : error instanceof HttpException && error.getStatus() === 400
            ? new AuthError(400, 'VALIDATION_ERROR', validationMessage)
            : oversizedBody || (error instanceof HttpException && error.getStatus() === 413)
              ? new AuthError(413, 'PAYLOAD_TOO_LARGE', validationMessage)
              : error instanceof HttpException && error.getStatus() === 404
                ? new AuthError(404, 'NOT_FOUND', 'Endpoint not found.')
                : new AuthError(500, 'INTERNAL_ERROR', 'An unexpected error occurred. Try again.');
    response.setHeader('Cache-Control', 'no-store');
    response.status(safe.getStatus()).json(safe.getResponse());
  }
}
