'use strict';
const {readFileSync,writeFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {join}=require('node:path');
const hash=b=>createHash('sha256').update(b).digest('hex');
function applyPatch(base){
const manifest=JSON.parse(readFileSync(join(__dirname,'manifest.json')));
if(JSON.parse(readFileSync(join(base,'package.json'))).version!==manifest.base_version)throw Error('busboy_base_version');
// Validate every before/after byte before the first mutation. Build has no network.
for(const r of manifest.files){
 if(hash(readFileSync(join(__dirname,r.path)))!==r.sha256)throw Error('busboy_patch_integrity');
 if(r.base_sha256&&hash(readFileSync(join(base,r.target)))!==r.base_sha256)throw Error('busboy_base_integrity');
}
for(const r of manifest.files.filter(r=>r.base_sha256))writeFileSync(join(base,r.target),readFileSync(join(__dirname,r.path)));
}
module.exports={applyPatch};
if(require.main===module)applyPatch('/app/node_modules/@fastify/busboy');
