@postgres
Feature: Each migration is saved on its own
  As the platform owner, I want a migration that fails to leave the ones before it in place, so that the next deploy
  carries on from there, and a migration can use what the one before it added.

  Background:
    Given a database the gateway has never used

  Scenario: A migration fails, and the one before it stays
    Given the database refuses changes to the gateway's tables once they exist
    When the gateway's migrations run
    Then the second migration has failed
    And only the first migration has been applied
    And the platform owner is told which migration failed and which one was kept

  Scenario: The next run starts at the migration that failed
    Given the database refuses changes to the gateway's tables once they exist
    And the gateway's migrations have run
    When the database accepts changes to the gateway's tables again
    And the gateway's migrations run
    Then that run has applied every migration except the first
    And running the migrations once more applies nothing

  Scenario: An old version is deployed after a newer one
    Given the gateway's migrations have run
    And a newer version has added a migration that this one doesn't have
    When the gateway's migrations run
    Then the run fails, and says which migration this version doesn't have
