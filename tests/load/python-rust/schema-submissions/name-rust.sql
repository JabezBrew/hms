ALTER TABLE lab_tests
    ADD CONSTRAINT lab_tests_display_name_nonblank
    CHECK (name IS NOT NULL AND btrim(name, E' \t\r\n') <> '');

-- rollback
ALTER TABLE lab_tests
    DROP CONSTRAINT lab_tests_display_name_nonblank;
