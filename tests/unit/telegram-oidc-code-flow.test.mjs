// Offline fixture: the configured fetch returns only synthetic token and JWKS responses; no Telegram credentials or network requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as client from 'openid-client';
import { beginTelegramOidc, discoverTelegramOidc, oidcProtocolDiagnostic, TELEGRAM_OIDC_ISSUER } from '../../server/domain/telegram-oidc.js';
const issuer = TELEGRAM_OIDC_ISSUER;
const redirect = 'https://zerno.invalid/api/auth/telegram-oidc/callback';
const clientId = '123456789';
const secret = 'fixture-only_not.real~secret';
const signer = generateKeyPairSync('rsa',{modulusLength:2048});
const unrelatedSigner = generateKeyPairSync('rsa',{modulusLength:2048});
const json = (v,status=200) => new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const hash = v => createHash('sha256').update(v).digest('base64url');
const discoveryMetadata = {issuer,authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',jwks_uri:issuer+'/.well-known/jwks.json',response_types_supported:['code'],code_challenge_methods_supported:['S256'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['client_secret_basic','client_secret_post']};
async function makeConfig(overrides={}) {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    assert.equal(new URL(input).href, issuer+'/.well-known/openid-configuration');
    assert.equal(options.method, 'GET');
    assert.equal(new Headers(options.headers).has('authorization'), false);
    assert.equal(options.body, undefined);
    return json({...discoveryMetadata,...overrides});
  };
  try { return (await discoverTelegramOidc({clientId,clientSecret:secret,redirectUri:redirect})).configuration; }
  finally { globalThis.fetch = savedFetch; }
}
async function fixture({badState=false,missingState=false,badSignature=false,badPKCE=false,phoneVerified=true,badAudience=false,badIssuer=false,expired=false,unexpectedNonce=false,providerError,missingIdToken=false,missingAccessToken=false,badTokenType=false}={}) {
  let auth, exchangeCount=0, jwksCount=0; const events=[];
  const config = await makeConfig();
  config[client.customFetch]=async (input, options) => {
    const url=new URL(input);
    if(url.href===issuer+'/.well-known/jwks.json') { jwksCount++; return json({keys:[{...signer.publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'}]}); }
    if(url.href!==issuer+'/token') throw new Error('Any unexpected network request is forbidden in fixture');
    exchangeCount++;
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'manual');
    const params=new URLSearchParams(options.body);
    // Telegram advertises client_secret_post in its discovery document.
    // Test the production discovery path and exact synthetic credentials;
    // no Authorization header, no duplicated form fields, no URL secrets.
    if (new Headers(options.headers).has('authorization') ||
        params.getAll('client_id').length !== 1 || params.getAll('client_secret').length !== 1 ||
        params.get('client_id') !== clientId || params.get('client_secret') !== secret)
      return json({error:'invalid_client'});
    if(params.get('grant_type')!=='authorization_code'||params.get('code')!=='fixture-code'||params.get('redirect_uri')!==redirect||hash(params.get('code_verifier')||'')!==auth.searchParams.get('code_challenge')||badPKCE) return json({error:'invalid_grant'},400);
    if (providerError) return json({error:providerError,error_description:'fictional-secret-not-for-logs'});
    const now=Math.floor(Date.now()/1000);
    const encode = v => Buffer.from(JSON.stringify(v)).toString('base64url');
    const header=encode({alg:'RS256',kid:'fixture-key'});
    const body=encode({iss:badIssuer?'https://other.invalid':issuer,aud:badAudience?'other-fixture-client':clientId,sub:'fixture-subject',iat:now,exp:expired?now-600:now+300,phone_number:'+70000000000',phone_number_verified:phoneVerified,...(unexpectedNonce?{nonce:'unexpected-fixture-nonce'}:{})});
    const signed=header+'.'+body;
    const idToken=signed+'.'+sign('RSA-SHA256',Buffer.from(signed),badSignature?unrelatedSigner.privateKey:signer.privateKey).toString('base64url');
    return json({...(missingAccessToken?{}:{access_token:'fixture-access-token'}),token_type:badTokenType?42:'Bearer',expires_in:3600,...(missingIdToken?{}:{id_token:idToken})});
  };
  client.enableNonRepudiationChecks(config);
  const attempt=await beginTelegramOidc({configuration:config,redirectUri:redirect},{brand:'coffee',privacyConsent:true,sharePhoneConsent:true,diagnostic:reason=>events.push(reason)});
  auth=new URL(attempt.authorizationUrl);
  assert.equal(auth.searchParams.get('response_type'),'code'); assert.equal(auth.searchParams.get('code_challenge_method'),'S256'); assert.ok(auth.searchParams.get('state'));
  const callback=new URL(redirect); callback.searchParams.set('code','fixture-code'); if(!missingState) callback.searchParams.set('state',badState?'different-fixture-state':auth.searchParams.get('state'));
  const result=await attempt.complete(callback); const replay=await attempt.complete(callback);
  return {result,events,exchangeCount,jwksCount,replay,auth};
}
test('documented Telegram-shaped signed ID token without nonce reaches review',async()=>{const r=await fixture(); assert.deepEqual(r.result,{status:'ownership-review-required'},JSON.stringify(r.events)); assert.equal(r.auth.searchParams.has('nonce'),false); assert.equal(r.exchangeCount,1); assert.ok(r.jwksCount>0); assert.deepEqual(r.replay,{status:'restart-required'});});
test('wrong state is refused before exchange',async()=>{const r=await fixture({badState:true}); assert.deepEqual(r.result,{status:'fallback'}); assert.equal(r.exchangeCount,0);});
test('provider rejects transaction where PKCE fails',async()=>{const r=await fixture({badPKCE:true}); assert.deepEqual(r.result,{status:'fallback'}); assert.equal(r.exchangeCount,1);});
test('wrong signature cannot reach verified identity',async()=>{const r=await fixture({badSignature:true}); assert.deepEqual(r.result,{status:'fallback'}); assert.ok(r.jwksCount>0);});
test('explicit unverified phone remains rejected',async()=>{const r=await fixture({phoneVerified:false}); assert.deepEqual(r.result,{status:'fallback'});});

test('missing state is refused before exchange',async()=>{const r=await fixture({missingState:true}); assert.deepEqual(r.result,{status:'fallback'}); assert.equal(r.exchangeCount,0);});
for(const option of ['badAudience','badIssuer','expired','unexpectedNonce']) test('invalid signed token '+option+' remains rejected',async()=>{const r=await fixture({[option]:true}); assert.deepEqual(r.result,{status:'fallback'});});

for(const [option,label] of [[{badState:true},'callback-state-rejected'],[{missingState:true},'callback-state-absent'],[{badSignature:true},'signature-rejected'],[{providerError:'invalid_client'},'token-client-rejected'],[{providerError:'invalid_grant'},'token-grant-rejected'],[{providerError:'invalid_request'},'token-request-rejected'],[{providerError:'fictional-unknown-value'},'token-access-token-shape-rejected'],[{missingIdToken:true},'id-token-absent-or-invalid-type'],[{missingAccessToken:true},'token-access-token-shape-rejected'],[{badTokenType:true},'token-type-shape-rejected']]) test('coarse diagnostic '+label,async()=>{const r=await fixture(option); assert.deepEqual(r.result,{status:'fallback'}); assert.equal(r.events[0],label); assert.ok(!JSON.stringify(r.events).includes('fictional-secret-not-for-logs'));});
test('unknown exception message is never emitted',()=>{assert.equal(oidcProtocolDiagnostic({code:'OAUTH_INVALID_RESPONSE',cause:{name:'OperationProcessingError',code:'OAUTH_INVALID_RESPONSE',message:'fictional-secret-not-for-logs'}}),'protocol-invalid-response');});

test('discovery rejects provider that stops advertising POST authentication', async () => {
  await assert.rejects(makeConfig({token_endpoint_auth_methods_supported:['client_secret_basic']}), /Unsupported Telegram OIDC configuration/);
});
test('discovery rejects unexpected token endpoint before any credentials can be exchanged', async () => {
  await assert.rejects(makeConfig({token_endpoint:'https://other.invalid/token'}), /Unsupported Telegram OIDC configuration/);
});
