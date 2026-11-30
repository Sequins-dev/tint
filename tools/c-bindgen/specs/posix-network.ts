import { targetNames, type BindingSpec, type FunctionSpec } from "../spec.ts";

function syscall(name: string, ...addresses: number[]): FunctionSpec {
  return {
    name,
    result: "OrErrno",
    parameters: Object.fromEntries(
      addresses.map((index) => [index, "Address"]),
    ),
  };
}
export default {
  library: "posix-network",
  summary: ["POSIX socket and system name resolution APIs."],
  targets: targetNames,
  defines: ["_DEFAULT_SOURCE"],
  headers: [
    "errno.h",
    "unistd.h",
    "stddef.h",
    "sys/socket.h",
    "sys/un.h",
    "netinet/in.h",
    "netinet/tcp.h",
    "arpa/inet.h",
    "netdb.h",
    "net/if.h",
  ],
  prelude: `
#define TINT_IP_MREQ_SIZE sizeof(struct ip_mreq)
#define TINT_IP_MREQ_INTERFACE offsetof(struct ip_mreq, imr_interface)
#define TINT_IPV6_MREQ_SIZE sizeof(struct ipv6_mreq)
#define TINT_IPV6_MREQ_INTERFACE offsetof(struct ipv6_mreq, ipv6mr_interface)
#define TINT_INET_SIZE sizeof(struct sockaddr_in)
#define TINT_INET6_SIZE sizeof(struct sockaddr_in6)
#define TINT_UNIX_ADDRESS_SIZE sizeof(struct sockaddr_un)
#define TINT_PORT offsetof(struct sockaddr_in, sin_port)
#define TINT_AI_SIZE sizeof(struct addrinfo)
#define TINT_AI_FLAGS offsetof(struct addrinfo, ai_flags)
#define TINT_AI_FAMILY offsetof(struct addrinfo, ai_family)
#define TINT_AI_SOCKTYPE offsetof(struct addrinfo, ai_socktype)
#define TINT_AI_ADDR offsetof(struct addrinfo, ai_addr)
#define TINT_AI_NEXT offsetof(struct addrinfo, ai_next)
#define TINT_EAI_ABS(value) ((value) < 0 ? -(value) : (value))
#define TINT_EAI_AGAIN TINT_EAI_ABS(EAI_AGAIN)
#define TINT_EAI_NONAME TINT_EAI_ABS(EAI_NONAME)
#define TINT_EAI_FAMILY TINT_EAI_ABS(EAI_FAMILY)
#define TINT_EAI_SERVICE TINT_EAI_ABS(EAI_SERVICE)
#define TINT_EAI_MEMORY TINT_EAI_ABS(EAI_MEMORY)
#define TINT_INET_ADDR offsetof(struct sockaddr_in, sin_addr)
#define TINT_INET6_ADDR offsetof(struct sockaddr_in6, sin6_addr)
#define TINT_UNIX_PATH offsetof(struct sockaddr_un, sun_path)
#define TINT_UNIX_SIZE sizeof(((struct sockaddr_un*)0)->sun_path)
#ifdef __APPLE__
#define TINT_SOCKET_LENGTH 1
#define TINT_KEEPIDLE TCP_KEEPALIVE
#else
#define TINT_SOCKET_LENGTH 0
#define TINT_KEEPIDLE TCP_KEEPIDLE
#endif
typedef struct { socklen_t size; int value; } TintSocketOption;
typedef struct { struct addrinfo *head; } TintAddressResult;
`,
  records: ["TintSocketOption", "TintAddressResult"],
  constants: [
    "AF_UNSPEC",
    "AF_INET",
    "AF_INET6",
    "AF_UNIX",
    "SOCK_STREAM",
    "SOCK_DGRAM",
    "SO_BROADCAST",
    "SO_RCVBUF",
    "SO_SNDBUF",
    "IPPROTO_IP",
    "IP_TTL",
    "IP_MULTICAST_TTL",
    "IP_MULTICAST_LOOP",
    "IP_ADD_MEMBERSHIP",
    "IP_DROP_MEMBERSHIP",
    "IPV6_UNICAST_HOPS",
    "IPV6_MULTICAST_HOPS",
    "IPV6_MULTICAST_LOOP",
    "IPV6_JOIN_GROUP",
    "IPV6_LEAVE_GROUP",
    "TINT_IP_MREQ_SIZE",
    "TINT_IP_MREQ_INTERFACE",
    "TINT_IPV6_MREQ_SIZE",
    "TINT_IPV6_MREQ_INTERFACE",
    "IPPROTO_TCP",
    "IPPROTO_IPV6",
    "IPV6_V6ONLY",
    "SOL_SOCKET",
    "SO_ERROR",
    "SO_REUSEADDR",
    "SO_KEEPALIVE",
    "TCP_NODELAY",
    "TINT_KEEPIDLE",
    "TINT_INET_ADDR",
    "TINT_INET6_ADDR",
    "TINT_UNIX_PATH",
    "TINT_UNIX_SIZE",
    "TINT_SOCKET_LENGTH",
    "EINTR",
    "EAGAIN",
    "EINPROGRESS",
    "EALREADY",
    "EISCONN",
    "EADDRINUSE",
    "EAFNOSUPPORT",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "SHUT_WR",
    "AI_ADDRCONFIG",
    "AI_V4MAPPED",
    "AI_ALL",
    "TINT_EAI_AGAIN",
    "TINT_EAI_NONAME",
    "TINT_EAI_FAMILY",
    "TINT_EAI_SERVICE",
    "TINT_EAI_MEMORY",
    "TINT_INET_SIZE",
    "TINT_INET6_SIZE",
    "TINT_UNIX_ADDRESS_SIZE",
    "TINT_PORT",
    "TINT_AI_SIZE",
    "TINT_AI_FLAGS",
    "TINT_AI_FAMILY",
    "TINT_AI_SOCKTYPE",
    "TINT_AI_ADDR",
    "TINT_AI_NEXT",
  ],
  functions: [
    syscall("socket"),
    syscall("bind", 1),
    syscall("listen"),
    syscall("accept", 1, 2),
    syscall("connect", 1),
    syscall("getsockname", 1, 2),
    syscall("getpeername", 1, 2),
    syscall("setsockopt"),
    syscall("getsockopt", 3, 4),
    syscall("shutdown"),
    syscall("recv"),
    syscall("send"),
    syscall("sendto", 4),
    syscall("recvfrom", 4, 5),
    "if_nametoindex",
    { name: "inet_pton", parameters: { 2: "Address" } },
    { name: "inet_ntop", parameters: { 1: "Address", 2: "Address" } },
    {
      name: "getaddrinfo",
      parameters: { 1: "Address", 2: "Address", 3: "Address" },
    },
    { name: "freeaddrinfo", parameters: { 0: "Address" } },
    {
      name: "getnameinfo",
      parameters: { 0: "Address", 2: "Address", 4: "Address" },
    },
    "gai_strerror",
  ],
} satisfies BindingSpec;
