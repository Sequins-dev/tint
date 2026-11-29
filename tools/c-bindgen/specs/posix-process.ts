import { targetNames, type BindingSpec, type FunctionSpec } from "../spec.ts";

function errno(name: string): FunctionSpec {
  return { name, result: "OrErrno" };
}

export default {
  library: "posix-process",
  summary: [
    "POSIX process and terminal operations for Node-compatible ESM modules.",
  ],
  targets: targetNames,
  defines: ["_GNU_SOURCE"],
  headers: [
    "errno.h",
    "fcntl.h",
    "poll.h",
    "signal.h",
    "spawn.h",
    "stddef.h",
    "sys/ioctl.h",
    "sys/socket.h",
    "sys/wait.h",
    "termios.h",
    "unistd.h",
  ],
  prelude: `
#define TINT_ACTIONS_SIZE sizeof(posix_spawn_file_actions_t)
#define TINT_TERMIOS_SIZE sizeof(struct termios)
#ifdef __APPLE__
#define TINT_NOSIGPIPE SO_NOSIGPIPE
#define TINT_NOSIGNAL 0
#else
#define TINT_NOSIGPIPE 0
#define TINT_NOSIGNAL MSG_NOSIGNAL
#endif
typedef struct TintPointerSlot { char *value; } TintPointerSlot;
`,
  records: ["winsize", "pollfd", "TintPointerSlot"],
  constants: [
    "TINT_ACTIONS_SIZE",
    "TINT_TERMIOS_SIZE",
    "TINT_NOSIGPIPE",
    "TINT_NOSIGNAL",
    "AF_UNIX",
    "SOCK_STREAM",
    "SOL_SOCKET",
    "EPIPE",
    "TCSANOW",
    "TIOCGWINSZ",
    "WNOHANG",
    "POLLIN",
    "POLLOUT",
    "POLLHUP",
    "POLLERR",
    "F_GETFL",
    "F_SETFL",
    "FD_CLOEXEC",
    "F_GETFD",
    "F_SETFD",
    "SIGTERM",
    "SIGKILL",
    "SIGINT",
    "SIGHUP",
    "SIGSTOP",
    "SIGCONT",
  ],
  functions: [
    "isatty",
    errno("tcgetattr"),
    errno("tcsetattr"),
    "cfmakeraw",
    {
      name: "ioctl",
      variant: "winsize",
      variadic: ["struct winsize *"],
      result: "OrErrno",
    },
    { name: "fcntl", variant: "get", variadic: [], result: "OrErrno" },
    { name: "fcntl", variant: "set", variadic: ["int"], result: "OrErrno" },
    errno("pipe"),
    errno("socketpair"),
    errno("setsockopt"),
    errno("send"),
    errno("poll"),
    errno("waitpid"),
    errno("kill"),
    "posix_spawn_file_actions_init",
    "posix_spawn_file_actions_destroy",
    "posix_spawn_file_actions_addclose",
    "posix_spawn_file_actions_adddup2",
    "posix_spawn_file_actions_addchdir_np",
    {
      name: "posix_spawnp",
      parameters: {
        3: "Address",
        4: { as: "Ptr", pointee: "TintPointerSlot" },
        5: "Address",
      },
    },
  ],
} satisfies BindingSpec;
