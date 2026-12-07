declare module "node:os" {
  export interface UserInfo {
    uid: number;
    gid: number;
    username: string;
    homedir: string;
    shell: string | null;
  }
  export interface NetworkInterfaceInfo {
    address: string;
    netmask: string;
    family: string;
    mac: string;
    internal: boolean;
    cidr: string | null;
    scopeid?: number;
  }
  export interface CpuTimes {
    user: number;
    nice: number;
    sys: number;
    idle: number;
    irq: number;
  }
  export interface CpuInfo {
    model: string;
    speed: number;
    times: CpuTimes;
  }
  export interface OsPriorityConstants {
    readonly PRIORITY_LOW: number;
    readonly PRIORITY_BELOW_NORMAL: number;
    readonly PRIORITY_NORMAL: number;
    readonly PRIORITY_ABOVE_NORMAL: number;
    readonly PRIORITY_HIGH: number;
    readonly PRIORITY_HIGHEST: number;
  }
  export interface OsDlopenConstants {
    readonly RTLD_LAZY: number;
    readonly RTLD_NOW: number;
    readonly RTLD_GLOBAL: number;
    readonly RTLD_LOCAL: number;
    readonly RTLD_DEEPBIND?: number;
  }
  export interface OsConstants {
    readonly UV_UDP_REUSEADDR: number;
    readonly dlopen: OsDlopenConstants;
    readonly errno: Readonly<Record<string, number>>;
    readonly signals: Readonly<Record<string, number>>;
    readonly priority: OsPriorityConstants;
  }
  export const EOL: "\n";
  export const devNull: "/dev/null";
  export const constants: OsConstants;
  export function arch(): "arm64" | "x64";
  export function availableParallelism(): number;
  export function cpus(): CpuInfo[];
  export function endianness(): "LE";
  export function freemem(): number;
  export function getPriority(pid?: number): number;
  export function homedir(): string;
  export function hostname(): string;
  export function loadavg(): [number, number, number];
  export function machine(): string;
  export function networkInterfaces(): Record<
    string,
    NetworkInterfaceInfo[] | undefined
  >;
  export function platform(): "darwin" | "linux";
  export function release(): string;
  export function setPriority(priority: number): void;
  export function setPriority(pid: number, priority: number): void;
  export function tmpdir(): string;
  export function totalmem(): number;
  export function type(): "Darwin" | "Linux";
  export function uptime(): number;
  export function userInfo(): UserInfo;
  export function version(): string;
  const os: {
    EOL: typeof EOL;
    arch: typeof arch;
    availableParallelism: typeof availableParallelism;
    constants: typeof constants;
    cpus: typeof cpus;
    devNull: typeof devNull;
    endianness: typeof endianness;
    freemem: typeof freemem;
    getPriority: typeof getPriority;
    homedir: typeof homedir;
    hostname: typeof hostname;
    loadavg: typeof loadavg;
    machine: typeof machine;
    networkInterfaces: typeof networkInterfaces;
    platform: typeof platform;
    release: typeof release;
    setPriority: typeof setPriority;
    tmpdir: typeof tmpdir;
    totalmem: typeof totalmem;
    type: typeof type;
    uptime: typeof uptime;
    userInfo: typeof userInfo;
    version: typeof version;
  };
  export default os;
}
