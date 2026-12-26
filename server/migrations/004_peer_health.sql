-- Track whether a peer is reachable, so sync and failover can prefer live nodes.
alter table peers add column fails int not null default 0;
