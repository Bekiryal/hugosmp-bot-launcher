import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { db, dataDir } from '../database/store.js';

const root = path.join(dataDir, 'network-profiles');
const wgBin = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:\\Program Files','WireGuard','wireguard.exe') : 'wg-quick';
const openvpnBin = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:\\Program Files','OpenVPN','bin','openvpn.exe') : 'openvpn';
function safe(row) { return { id:row.id,name:row.name,protocol:row.protocol,location:row.location,status:row.status,connectedAt:row.connected_at,lastError:row.last_error,createdAt:row.created_at }; }
function exec(bin,args,timeout=30000,windowsHide=true) { return new Promise((resolve,reject)=>{const p=spawn(bin,args,{windowsHide,stdio:['ignore','pipe','pipe']});let out='',err='';const t=setTimeout(()=>{p.kill();reject(new Error('VPN-Befehl hat das Zeitlimit überschritten.'));},timeout);p.stdout.on('data',d=>out+=d.toString());p.stderr.on('data',d=>err+=d.toString());p.on('error',e=>{clearTimeout(t);reject(new Error(`${path.basename(bin)} nicht verfügbar: ${e.message}`));});p.on('close',code=>{clearTimeout(t);code===0?resolve(out.trim()):reject(new Error((err||`${path.basename(bin)} beendet mit Code ${code}`).slice(0,800)));});}); }
function elevated(bin,args,timeout=45000){if(process.platform!=='win32')return exec(bin,args,timeout);const quote=value=>`'${String(value).replaceAll("'","''")}'`;const command=`$p=Start-Process -FilePath ${quote(bin)} -ArgumentList @(${args.map(quote).join(',')}) -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;return exec('powershell.exe',['-NoProfile','-Command',command],timeout,false);}
export const networkManager = {
  async list() { await fsp.mkdir(root,{recursive:true,mode:0o700});return {platform:process.platform,profiles:db.prepare('SELECT * FROM network_profiles ORDER BY created_at').all().map(safe)}; },
  async add({name,protocol,configPath,location=''}) {
    if(!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,47}$/.test(name)||!['wireguard','openvpn'].includes(protocol))throw new Error('Profilname oder Protokoll ungültig.');
    const ext=protocol==='wireguard'?'.conf':'.ovpn';if(path.extname(configPath).toLowerCase()!==ext)throw new Error(`Für ${protocol} wird ${ext} erwartet.`);
    const stat=await fsp.stat(configPath);if(!stat.isFile()||stat.size>256*1024)throw new Error('Konfigurationsdatei fehlt oder überschreitet 256 KB.');
    const id=crypto.randomUUID(),dest=path.join(root,`${id}${ext}`);await fsp.mkdir(root,{recursive:true,mode:0o700});await fsp.copyFile(configPath,dest);try{await fsp.chmod(dest,0o600);}catch{}
    const now=new Date().toISOString();db.prepare('INSERT INTO network_profiles(id,name,protocol,config_path,location,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id,name,protocol,dest,String(location).slice(0,80),now,now);return this.get(id);
  },
  get(id){const row=db.prepare('SELECT * FROM network_profiles WHERE id=?').get(id);if(!row)throw new Error('Profil nicht gefunden.');return row;},
  async connect(id){const p=this.get(id);try{if(process.platform==='win32'){if(p.protocol==='wireguard')await elevated(wgBin,['/installtunnelservice',p.config_path]);else await elevated(openvpnBin,['--config',p.config_path,'--daemon']);}else if(p.protocol==='wireguard')await exec('wg-quick',['up',p.config_path]);else await exec(openvpnBin,['--config',p.config_path,'--daemon']);db.prepare("UPDATE network_profiles SET status='connected',connected_at=?,last_error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),new Date().toISOString(),id);}catch(e){db.prepare("UPDATE network_profiles SET status='error',last_error=?,updated_at=? WHERE id=?").run(e.message.slice(0,800),new Date().toISOString(),id);throw e;}return this.get(id);},
  async disconnect(id){const p=this.get(id),base=path.basename(p.config_path,path.extname(p.config_path));try{if(process.platform==='win32'){if(p.protocol==='wireguard')await elevated(wgBin,['/uninstalltunnelservice',base]);else await elevated('taskkill.exe',['/IM','openvpn.exe','/F']);}else if(p.protocol==='wireguard')await exec('wg-quick',['down',p.config_path]);else await exec('pkill',['-f',`openvpn --config ${p.config_path}`]);db.prepare("UPDATE network_profiles SET status='offline',connected_at=NULL,last_error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),id);}catch(e){db.prepare('UPDATE network_profiles SET last_error=?,updated_at=? WHERE id=?').run(e.message.slice(0,800),new Date().toISOString(),id);throw e;}return this.get(id);},
  async remove(id){const p=this.get(id);if(p.status==='connected')throw new Error('Tunnel zuerst trennen.');db.prepare('DELETE FROM network_profiles WHERE id=?').run(id);await fsp.rm(p.config_path,{force:true});return true;},
  async components(){const found={platform:os.platform(),wireguard:false,openvpn:false};if(process.platform==='win32'){found.wireguard=fs.existsSync(wgBin);found.openvpn=fs.existsSync(openvpnBin);return found;}for(const [key,bin] of [['wireguard','wg-quick'],['openvpn','openvpn']])try{await exec(bin,['--version'],5000);found[key]=true;}catch{}return found;}
};
