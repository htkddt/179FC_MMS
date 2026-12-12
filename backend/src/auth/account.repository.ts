import { Injectable } from '@nestjs/common';
import { Document, Filter } from 'mongodb';
import { DatabaseClientService } from '../database/database-client.service';
import { authUnavailable } from './auth.errors';
import { AccountRole, isAccountRole } from './account-role';

export interface CurrentAccount {
  id: string;
  role: AccountRole;
  memberId: string;
}

export interface LoginAccount extends CurrentAccount {
  passwordHash?: string;
}

@Injectable()
export class AccountRepository {
  constructor(private readonly database: DatabaseClientService) {}

  findByIdentifier(identifier: string): Promise<LoginAccount | null> {
    return this.find({ loginIdentifiers: identifier }, true);
  }

  findById(id: string): Promise<CurrentAccount | null> {
    return this.find({ id }, false);
  }

  private async find(query: Filter<Document>, credentials: boolean): Promise<LoginAccount | null> {
    let records: Document[];
    try {
      // Refuse ambiguous legacy data even before the unique index is installed.
      records = await this.database.getDatabase().collection('accounts').find(query, {
        projection: { _id: 0, id: 1, role: 1, memberId: 1, ...(credentials ? { passwordHash: 1 } : {}) },
        maxTimeMS: 5000,
        signal: AbortSignal.timeout(5000),
      }).limit(2).toArray();
    } catch {
      throw authUnavailable();
    }
    if (records.length !== 1) return null;
    const account = records[0];
    if (typeof account.id !== 'string' || !account.id ||
        typeof account.memberId !== 'string' || !account.memberId ||
        !isAccountRole(account.role)) return null;
    return {
      id: account.id, role: account.role, memberId: account.memberId,
      ...(credentials && typeof account.passwordHash === 'string' ? { passwordHash: account.passwordHash } : {}),
    };
  }
}
