# Step 1: Switch to Backend folder
cd backend

# Step 2: build backend image
docker build -t flask-backend .

# Step 3: run backend container
docker run -d --name backend-container -p 5000:5000 flask-backend

# Step 4: Confirm container is running
docker ps

# Step: test docker health endpoint
curl http://localhost:5000/api/health

# Step 5: Verify non-root user
docker exec backend-container whoami

# Important
Please have docker installed on laptop for commands to work
