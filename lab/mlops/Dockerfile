# Image du labo MLOps de sysbank. Base Python 3.12 officielle, épinglée par son empreinte
# (digest) : la même base à chaque construction. up.sh passe PYTHON_IMAGE et REQS depuis
# versions.env ; REQS=requirements-ancien.txt construit l'image « ancienne » du module 5.
ARG PYTHON_IMAGE=python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
FROM ${PYTHON_IMAGE}
ARG REQS=requirements.txt

# Pas de .pyc écrits dans le dossier monté, sortie non tamponnée (les lignes arrivent dans
# l'ordre), pas de vérification de version de pip au lancement.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/tmp

COPY ${REQS} /opt/requirements.txt
# --no-cache-dir : pas de cache pip dans l'image ; --require-hashes n'est pas utilisé, les
# versions exactes suffisent ici.
RUN pip install --no-cache-dir -r /opt/requirements.txt

WORKDIR /labo
CMD ["python"]
