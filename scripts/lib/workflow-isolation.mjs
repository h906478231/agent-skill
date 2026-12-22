import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'

// 只挂载运行时、只读工作流与一个可写测试副本。适配器在隔离边界外。
export function isolation(cwd, source) {
  const work = realpathSync(cwd), files = realpathSync(source)
  const node = realpathSync(process.execPath)
  const env = { OPENSSL_CONF: '/dev/null', HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LANG: 'en_US.UTF-8' }
  let exe, args
  if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    exe = '/usr/bin/sandbox-exec'
    const paths = ['/System','/usr/lib','/usr/share','/usr/bin','/bin','/Library/Developer/CommandLineTools','/Applications/Xcode.app',
      '/opt/homebrew/Cellar','/opt/homebrew/opt','/usr/local/Cellar','/usr/local/opt',files,node]
    const read = paths.map(p => `(subpath ${JSON.stringify(p)})`).join(' ')
    args = ['-p', `(version 1)(deny default)(allow process* sysctl-read mach-lookup file-read-metadata)
      (allow file-read* file-map-executable ${read} (literal "/") (subpath "/dev"))
      (allow file-read* file-write* (subpath ${JSON.stringify(work)}) (literal "/dev/null"))
      (deny network*)`]
  } else if (process.platform === 'linux' && existsSync('/usr/bin/bwrap')) {
    exe = '/usr/bin/bwrap'
    const paths = ['/bin','/usr','/lib','/lib64',node,files].filter(p => existsSync(p))
    args = ['--die-with-parent','--unshare-all','--new-session','--dev','/dev','--proc','/proc',
      ...paths.flatMap(p => ['--ro-bind', p, p]), '--bind',work,work,'--chdir',work,'--']
  } else throw Error('无法核实隔离，未验证')
  function run(command, argv, timeout = 900000, input) {
    // 门禁在临时目录创建随机 Git 索引，不能把该索引本身计入实现指纹。
    if (existsSync(work+'/.git')) env.TMPDIR=work+'/.git'
    const result = spawnSync(exe, [...args, command, ...argv], { cwd: work, env, input, encoding:'utf8', timeout, killSignal:'SIGKILL', maxBuffer: 8*1024*1024 })
    if (result.error || result.signal || result.status === null) throw result.error || Error(`运行中断 ${result.signal}`)
    return result
  }
  // 在启动被测命令之前，用同一沙箱对自身和子进程做拒绝测试。
  const connect = `const s=require('net').connect(9,'127.0.0.1');s.on('connect',()=>process.exit(1));s.on('error',e=>process.exit(['EPERM','EACCES','ENETUNREACH'].includes(e.code)?0:1))`
  const probe = run(node, ['-e', `if(require('child_process').spawnSync(process.execPath,['-e',${JSON.stringify(connect)}]).status!==0)process.exit(1);${connect}`], 5000)
  if (probe.status !== 0) throw Error('未验证，无法核实进程及子进程断网 ' + probe.stderr.slice(0,250))
  return run
}
