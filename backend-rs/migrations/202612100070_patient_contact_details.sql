-- Contact information is an exact administrative projection, isolated from
-- general patient rows, patient search, and the Chronicle startup payload.
CREATE TABLE patient_contact_details (
    patient_id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    version uuid NOT NULL,
    email varchar(254),
    phone_number varchar(64),
    address_line1 varchar(200),
    address_line2 varchar(200),
    city varchar(100),
    state varchar(100),
    postal_code varchar(32),
    country varchar(100),
    emergency_contact_name varchar(100),
    emergency_contact_phone varchar(64),
    emergency_contact_relationship varchar(100),
    CONSTRAINT patient_contact_details_same_facility_fk
        FOREIGN KEY (facility_id, patient_id)
        REFERENCES patients (facility_id, id)
        ON DELETE RESTRICT
);
