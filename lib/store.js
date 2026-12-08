'use strict';
const { LocalStore } = require('./local-store');
const { EosStore } = require('../adapter/storage/eos');
const { MysqlStore } = require('../adapter/storage/mysql');
const config = require('../config');

function createStore() {
  if (config.store === 'eos') return new EosStore(config.eos);
  if (config.store === 'mysql') return new MysqlStore(config.mysql);
  return new LocalStore(config.dataDir);
}

module.exports = { createStore, LocalStore, EosStore, MysqlStore };
