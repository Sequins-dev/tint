// glibc sys/epoll.h, sys/eventfd.h, sys/signalfd.h, signal.h, unistd.h.
declare module "tint:c/linux-reactor" {
  import type {
    Address,
    i32,
    i64,
    OrErrno,
    Ptr,
    u32,
    Variadic,
  } from "tint:ffi";
  export function epoll_create1(flags: i32): OrErrno<i32>;
  export function eventfd(initial: u32, flags: i32): OrErrno<i32>;
  export function epoll_ctl(
    queue: i32,
    operation: i32,
    fd: i32,
    event: Ptr<void>,
  ): OrErrno<i32>;
  export function epoll_ctl$delete(
    queue: i32,
    operation: i32,
    fd: i32,
    event: Address<void>,
  ): OrErrno<i32>;
  export function epoll_wait(
    queue: i32,
    events: Ptr<void>,
    capacity: i32,
    timeout: i32,
  ): OrErrno<i32>;
  export function syscall$pidfd_open(
    number: i64,
    pid: Variadic<i32>,
    flags: Variadic<u32>,
  ): OrErrno<i64>;
  export function sigprocmask(
    how: i32,
    set: Ptr<void>,
    oldset: Address<void>,
  ): OrErrno<i32>;
  export function signalfd(fd: i32, mask: Ptr<void>, flags: i32): OrErrno<i32>;
}
