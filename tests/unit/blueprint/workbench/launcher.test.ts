import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

it('launches a local workbench without printing its token', async () => {
  const child = spawn(process.execPath,[path.resolve('scripts/blueprint-workbench.cjs')],{env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot},stdio:['ignore','pipe','pipe']});
  let output = '', errors = '';
  child.stdout.on('data',chunk => {output += String(chunk);}); child.stderr.on('data',chunk => {errors += String(chunk);});
  try {
    const port = await new Promise<number>((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error('launcher did not become ready')),15000);
      child.stdout.on('data',() => {const match = output.match(/^Workbench: http:\/\/127\.0\.0\.1:(\d+)\/\s*$/); if (match) {clearTimeout(timer); resolve(Number(match[1]));}});
      child.once('exit',() => {clearTimeout(timer); reject(new Error('launcher exited early'));});
    });
    const page = await new Promise<string>((resolve,reject) => http.get({host:'127.0.0.1',port,path:'/'},res => {let body = ''; res.on('data',chunk => {body += String(chunk);}); res.on('end',() => resolve(body));}).on('error',reject));
    const token = page.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    expect(token).toHaveLength(64); expect(output.includes(token)).toBe(false); expect(errors.includes(token)).toBe(false); expect(page.includes('Blueprint workbench')).toBe(true);
  } finally { child.kill(); }
},20000);
