CREATE UNIQUE INDEX lab_tests_facility_normalized_code_uniq
    ON lab_tests (facility_id, lower(btrim(code, ' ')));

-- rollback
DROP INDEX lab_tests_facility_normalized_code_uniq;
