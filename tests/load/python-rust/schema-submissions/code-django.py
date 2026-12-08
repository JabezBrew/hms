from django.db import migrations, models
from django.db.models.functions import Lower, Trim


class Migration(migrations.Migration):
    dependencies = [("laboratory", "0011_lab_search_trigram_indexes")]

    operations = [
        migrations.AddConstraint(
            model_name="labtestcatalog",
            constraint=models.UniqueConstraint(
                models.F("facility"), Lower(Trim("code")),
                name="lab_test_facility_normalized_code_uniq",
            ),
        ),
    ]
