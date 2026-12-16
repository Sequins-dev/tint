const u = new URL("https://example.com/a/b?x=1&y=2");
const data = JSON.parse(
  JSON.stringify({ host: u.hostname, x: u.searchParams.get("x") }),
);
console.log("STARTUP_OK:" + data.host + ":" + data.x);
