'use strict';
class runtime {
  static plan;
  static config;
  static servers = {};
  static processQueues = [];
  static notifierList = {};
  static notificationsList = {};
  static calendars = {};
  static executors = {};
  static notifiers = {};
  static triggers = {};
  static forcedInitChainsIds;
  static endOnforcedInitChainsIds;
  static forcedInitChainsErrored = false;
  static forcedChainsIterations = {};
  static started = false;
  static queueSubscriptions = [];
}

module.exports = runtime;
