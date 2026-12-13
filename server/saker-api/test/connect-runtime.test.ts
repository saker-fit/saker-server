import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticDatabaseOptions } from '../src/connect-runtime.js';

const project = 'abcdefghijklmnopqrst';
const issuer = new URL('https://' + project + '.supabase.co/auth/v1');
const endpoint = 'aws-0-us-east-2.pooler.supabase.com:5432/postgres';
const url = 'postgresql://saker_semantic.' + project + ':test-only@' + endpoint;

void test('restricted database transport supports pinned Supabase session pooling with verified TLS', () => {
  const options = semanticDatabaseOptions(url, issuer);
  assert.equal(options.connectionString, url);
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
  assert.equal(options.max, 5);
  assert.equal(options.connectionTimeoutMillis, 1000);
  assert.equal(options.statement_timeout, 7000);
  assert.equal(options.query_timeout, 8000);
  assert.equal(options.idleTimeoutMillis, 300000);
  assert.equal(
    semanticDatabaseOptions(
      'postgresql://saker_semantic:p@127.0.0.1:5432/postgres',
    ).ssl,
    false,
  );
  assert.deepEqual(
    semanticDatabaseOptions('postgresql://saker_semantic:p@db.example/postgres')
      .ssl,
    { rejectUnauthorized: true },
  );
});

void test('pooler routing cannot select another project, role, transport or session options', () => {
  const rejected = [
    url.replace(project, 'zyxwvutsrqponmlkjihg'),
    url.replace('saker_semantic.', 'postgres.'),
    url.replace('saker_semantic.', 'service_role.'),
    url.replace('saker_semantic.', 'saker_semantic%2eother.'),
    url.replace('.pooler.supabase.com', '.pooler.supabase.com.evil.example'),
    url.replace('aws-0-us-east-2.pooler.supabase.com', '127.0.0.1'),
    url.replace(':5432/', ':6543/'),
    url.replace('/postgres', '/other'),
    url.replace('postgresql:', 'https:'),
    url.replace(':test-only@', '@'),
    url + '?sslmode=disable',
    url + '?options=-c%20role%3Dpostgres',
    url + '#fragment',
    'postgresql://%ZZ:p@db.example/postgres',
  ];
  for (const value of rejected)
    assert.throws(() => semanticDatabaseOptions(value, issuer));
  assert.throws(() => semanticDatabaseOptions(url));
  assert.throws(() =>
    semanticDatabaseOptions(url, new URL('https://other.example/auth/v1')),
  );
  assert.throws(() =>
    semanticDatabaseOptions(
      url,
      new URL('http://' + project + '.supabase.co/auth/v1'),
    ),
  );
  assert.throws(() =>
    semanticDatabaseOptions(
      url,
      new URL('https://' + project + '.supabase.co/other'),
    ),
  );
});
